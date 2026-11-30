import type { SQLiteDatabase } from "expo-sqlite";
import {
  AI_PHOTO_CONSENT_VERSION,
  explicitPickReopens,
  type AnalyzePhotoResponse,
  type CheckHashesResponse,
  type PhotoSource,
} from "@fitlogr/shared";
import { ApiError, OfflineError, SessionExpired, api } from "../api";
import { debugLog } from "../engine/debugLog";
import { findLocalDuplicate } from "./dedup";
import { errorText } from "./multipart";
import { deviceTimeZone, localDateISO } from "../dates";
import { readSetting, writeServerMeal, writeSetting, type MealItemRecord } from "../db";
import type { PreparedMealImage } from "./prepare";

export type ImportKind = "meal" | "not_meal" | "duplicate" | "skipped" | "offline" | "rate_limited" | "consent" | "error";

export interface StoredPhotoEstimate {
  name?: string;
  kcal?: number;
  protein_g?: number;
  carbs_g?: number;
  fat_g?: number;
  items?: { name: string; kcal: number }[];
  reason?: string;
  confidence?: number;
}

export interface ImportResult {
  kind: ImportKind;
  message: string;
  /** Set when photo analysis is rate limited: wait this long before sending another photo. */
  retryAfterSeconds?: number;
  remotePhotoId?: string | null;
  mealId?: string | null;
  name?: string;
  kcal?: number;
  classification?: "meal" | "workout" | "ignore" | null;
  confidence?: number | null;
  estimate?: StoredPhotoEstimate | null;
}

/** Photos being sent right now, so two scans running at once never upload the same photo twice. */
const inFlight = new Set<string>();

/** True when this local photo was already handled (or is being sent) and should not be prepared again. */
export async function alreadyChecked(db: SQLiteDatabase, assetId: string): Promise<boolean> {
  if (inFlight.has(assetId)) return true;
  const seen = await db.getFirstAsync<{ scan_status: string }>(
    "SELECT scan_status FROM local_media_assets WHERE local_asset_id = ?",
    assetId,
  );
  // Queued photos still need analysis. Pending and error are retried too.
  return Boolean(seen && seen.scan_status !== "pending" && seen.scan_status !== "error" && seen.scan_status !== "queued");
}

export async function importPreparedPhoto(
  db: SQLiteDatabase,
  image: PreparedMealImage,
  input: {
    capturedAt: string;
    localDate: string;
    source: PhotoSource;
    assetId?: string;
    forceMeal?: boolean;
    onDeviceVerdict?: string;
    onDeviceLabels?: { id: string; confidence: number }[];
  },
): Promise<ImportResult> {
  if ((await readSetting(db, "ai_photo_consent_version")) !== AI_PHOTO_CONSENT_VERSION) {
    return { kind: "consent", message: "Agree to photo analysis before sending a meal photo." };
  }
  const assetId = input.assetId ?? image.sha256;
  if (inFlight.has(assetId)) {
    return { kind: "duplicate", message: "That photo is already being checked." };
  }

  const localMatch = await findLocalDuplicate(db, {
    assetId,
    sha256: image.sha256,
    dhash: image.dhash,
    capturedAt: input.capturedAt,
    localDate: input.localDate,
    forceMeal: input.forceMeal,
  });
  if (localMatch) {
    if (!localMatch.preserveExistingRow) {
      const status = localMatch.kind === "duplicate" ? "duplicate" : localMatch.kind === "skipped" ? "excluded" : "ignore";
      await remember(db, {
        assetId,
        image,
        capturedAt: input.capturedAt,
        localDate: input.localDate,
        status,
        photoId: localMatch.remotePhotoId,
        mealId: localMatch.mealId,
      });
    }
    await debugLog(db, {
      area: "photo",
      message: `Skipped local duplicate (${localMatch.reason}) for ${input.localDate}`,
      detail: { assetId, reason: localMatch.reason, mealId: localMatch.mealId, remotePhotoId: localMatch.remotePhotoId },
    });
    return {
      kind: localMatch.kind,
      message: localMatch.message,
      mealId: localMatch.mealId,
      remotePhotoId: localMatch.remotePhotoId,
    };
  }

  inFlight.add(assetId);
  try {
    await debugLog(db, {
      area: "photo",
      message: `Sending ${input.source} photo for ${input.localDate}${input.forceMeal ? " (chosen in the app)" : ""}`,
      detail: { assetId, capturedAt: input.capturedAt, bytes: image.bytes.byteLength, hasDhash: Boolean(image.dhash) },
    });
    const hashes = await api.send<CheckHashesResponse>("POST", "/photos/check-hashes", {
      items: [
        {
          content_sha256: image.sha256,
          perceptual_hash: image.dhash,
          captured_at: input.capturedAt,
        },
      ],
    });
    const match = hashes.results[0];
    if (match && match.status !== "new" && !explicitPickReopens(match.status, input.forceMeal === true)) {
      if (match.status === "excluded") {
        await remember(db, {
          assetId,
          image,
          capturedAt: input.capturedAt,
          localDate: input.localDate,
          status: "excluded",
          photoId: match.photo_id,
          mealId: null,
        });
        return { kind: "skipped", message: "That photo was marked not a meal.", remotePhotoId: match.photo_id, mealId: null };
      }
      if (match.status === "non_meal") {
        await remember(db, {
          assetId,
          image,
          capturedAt: input.capturedAt,
          localDate: input.localDate,
          status: "ignore",
          photoId: match.photo_id,
          mealId: null,
        });
        return { kind: "not_meal", message: "That doesn't look like a meal, so it wasn't added.", remotePhotoId: match.photo_id, mealId: null };
      }
      await remember(db, {
        assetId,
        image,
        capturedAt: input.capturedAt,
        localDate: input.localDate,
        status: "duplicate",
        photoId: match.photo_id,
        mealId: match.meal_id,
      });
      // The meal may exist only on the server. When forceMeal is true, ask analyze to return it so it can be written here.
      if (!input.forceMeal) {
        return {
          kind: "duplicate",
          message: "That meal photo is already logged.",
          remotePhotoId: match.photo_id,
          mealId: match.meal_id,
        };
      }
    }

    const metadata = {
      content_sha256: image.sha256,
      perceptual_hash: image.dhash,
      captured_at: input.capturedAt,
      local_date: input.localDate,
      timezone: deviceTimeZone(),
      source: input.source,
      force_meal: input.forceMeal === true,
      // This app keeps the photo on the phone. Older builds omit the flag and still use the album.
      upload_to_google_photos: false,
      ...(input.onDeviceVerdict ? { on_device_verdict: input.onDeviceVerdict } : {}),
      ...(input.onDeviceLabels ? { on_device_labels: input.onDeviceLabels } : {}),
    };
    // Bytes, not a `{ uri }` form part. Expo's fetch rejects that part before the request leaves the phone
    // and the failure used to be reported as "offline" even on a working connection.
    const analyzed = await api.uploadJpeg<AnalyzePhotoResponse>("/photos/analyze", metadata, image.bytes);
    if (analyzed.meal) {
      await writeServerMeal(db, {
        id: analyzed.meal.id,
        localDate: analyzed.meal.local_date,
        name: analyzed.meal.name,
        eatenAt: analyzed.meal.eaten_at,
        caloriesKcal: analyzed.meal.calories_kcal,
        proteinG: analyzed.meal.protein_g,
        carbsG: analyzed.meal.carbs_g,
        fatG: analyzed.meal.fat_g,
        badge: analyzed.meal.is_user_edited ? "edited" : "ai",
        photoId: analyzed.photo.id,
        mealType: analyzed.meal.meal_type,
        timezone: analyzed.meal.timezone,
        isUserEdited: analyzed.meal.is_user_edited,
        updatedAt: analyzed.meal.updated_at,
        items: analyzed.meal.items.filter((item) => !item.deleted_at).map(toLocalItem),
      });
    }
    const storedEstimate = buildStoredEstimate(analyzed);
    const storedStatus =
      analyzed.outcome === "duplicate"
        ? "duplicate"
        : analyzed.outcome === "meal"
          ? "meal"
          : analyzed.classification ?? "ignore";
    await remember(db, {
      assetId,
      image,
      capturedAt: input.capturedAt,
      localDate: input.localDate,
      status: storedStatus,
      photoId: analyzed.photo.id,
      mealId: analyzed.meal?.id ?? null,
      classification: analyzed.classification ?? (analyzed.meal ? "meal" : null),
      confidence: analyzed.estimate?.confidence ?? null,
      estimate: storedEstimate,
      aiAt: new Date().toISOString(),
    });
    const shared = {
      remotePhotoId: analyzed.photo.id,
      mealId: analyzed.meal?.id ?? null,
      name: analyzed.meal?.name ?? analyzed.estimate?.items[0]?.name,
      kcal: analyzed.meal?.calories_kcal ?? analyzed.estimate?.kcal,
      classification: analyzed.classification ?? (analyzed.meal ? ("meal" as const) : null),
      confidence: analyzed.estimate?.confidence ?? null,
      estimate: storedEstimate,
    };
    await debugLog(db, {
      area: "analysis",
      message: analyzed.meal
        ? `Meal on ${analyzed.meal.local_date}: ${analyzed.meal.name} (${Math.round(analyzed.meal.calories_kcal)} kcal)`
        : `No meal. outcome ${analyzed.outcome}, classification ${analyzed.classification ?? "none"}`,
      detail: { assetId, outcome: analyzed.outcome, classification: analyzed.classification, mealId: analyzed.meal?.id ?? null },
    });
    if (analyzed.outcome === "not_meal") {
      const workout = analyzed.classification === "workout";
      return { kind: "not_meal", message: workout ? "Workout photo recorded." : "That doesn't look like a meal, so it wasn't added.", ...shared };
    }
    if (analyzed.outcome === "duplicate") return { kind: "duplicate", message: "That meal photo is already logged.", ...shared };
    return { kind: "meal", message: analyzed.meal ? `Logged ${analyzed.meal.name}.` : "Meal photo analyzed.", ...shared };
  } catch (error) {
    if (error instanceof OfflineError) {
      await remember(db, {
        assetId,
        image,
        capturedAt: input.capturedAt,
        localDate: input.localDate,
        status: "pending",
        photoId: null,
        mealId: null,
      });
      await debugLog(db, {
        area: "photo",
        message: "Called offline after a retry. The photo stays pending.",
        detail: { assetId, reason: error.reason },
      });
      return { kind: "offline", message: "You're offline. fitlogr will send this photo when you reconnect." };
    }
    if (error instanceof SessionExpired) throw error;
    if (error instanceof ApiError && error.status === 429) {
      // Not remembered: the photo is sent again once the limit resets.
      const wait = error.retryAfterSeconds ?? 60;
      return { kind: "rate_limited", message: rateLimitMessage(wait), retryAfterSeconds: wait };
    }
    if (error instanceof ApiError && error.code === "AI_CONSENT_REQUIRED") {
      await writeSetting(db, "ai_photo_consent_pending", "1");
      return { kind: "consent", message: "Agree to photo analysis before sending a meal photo." };
    }
    await remember(db, {
      assetId,
      image,
      capturedAt: input.capturedAt,
      localDate: input.localDate,
      status: "error",
      photoId: null,
      mealId: null,
    });
    const message = error instanceof ApiError ? error.message : `The photo could not be sent. ${errorText(error)}`;
    await debugLog(db, {
      area: "analysis",
      message: "Photo did not become a meal",
      detail: { assetId, message, name: error instanceof Error ? error.name : "unknown" },
    });
    return { kind: "error", message };
  } finally {
    inFlight.delete(assetId);
  }
}

function buildStoredEstimate(analyzed: AnalyzePhotoResponse): StoredPhotoEstimate | null {
  const meal = analyzed.meal;
  const est = analyzed.estimate;
  if (!meal && !est) return null;
  const mealItems = meal?.items
    .filter((item) => !item.deleted_at)
    .map((item) => ({ name: item.name, kcal: item.calories_kcal }));
  return {
    name: meal?.name,
    kcal: meal?.calories_kcal ?? est?.kcal,
    protein_g: meal?.protein_g,
    carbs_g: meal?.carbs_g,
    fat_g: meal?.fat_g,
    items: mealItems && mealItems.length > 0 ? mealItems : est?.items,
    reason: est?.reason,
    confidence: est?.confidence,
  };
}

/** "fitlogr can analyze more photos in about 4 minutes." / "...in about 3 hours." */
export function rateLimitMessage(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  const when = minutes < 90 ? `${minutes} minute${minutes === 1 ? "" : "s"}` : `${Math.round(minutes / 60)} hours`;
  return `Photo analysis limit reached. fitlogr can analyze more photos in about ${when}.`;
}

export function capturedToday(date = new Date()): { capturedAt: string; localDate: string } {
  return { capturedAt: date.toISOString(), localDate: localDateISO(date) };
}

async function remember(
  db: SQLiteDatabase,
  input: {
    assetId: string;
    image: PreparedMealImage;
    capturedAt: string;
    localDate: string;
    status: string;
    photoId: string | null;
    mealId: string | null;
    classification?: string | null;
    confidence?: number | null;
    estimate?: StoredPhotoEstimate | null;
    aiAt?: string | null;
  },
): Promise<void> {
  const now = new Date().toISOString();
  await db.runAsync(
    `INSERT INTO local_media_assets (
       local_asset_id, uri, content_sha256, perceptual_hash, captured_at, capture_date, scan_status,
       remote_photo_id, meal_id, ai_classification, ai_confidence, ai_estimate_json, ai_at,
       google_pending, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
     ON CONFLICT(local_asset_id) DO UPDATE SET
       uri = excluded.uri,
       content_sha256 = excluded.content_sha256,
       perceptual_hash = COALESCE(excluded.perceptual_hash, local_media_assets.perceptual_hash),
       captured_at = COALESCE(excluded.captured_at, local_media_assets.captured_at),
       capture_date = COALESCE(excluded.capture_date, local_media_assets.capture_date),
       scan_status = excluded.scan_status,
       remote_photo_id = COALESCE(excluded.remote_photo_id, local_media_assets.remote_photo_id),
       meal_id = COALESCE(excluded.meal_id, local_media_assets.meal_id),
       ai_classification = COALESCE(excluded.ai_classification, local_media_assets.ai_classification),
       ai_confidence = COALESCE(excluded.ai_confidence, local_media_assets.ai_confidence),
       ai_estimate_json = COALESCE(excluded.ai_estimate_json, local_media_assets.ai_estimate_json),
       ai_at = COALESCE(excluded.ai_at, local_media_assets.ai_at),
       google_pending = 0,
       updated_at = excluded.updated_at`,
    input.assetId,
    input.image.uri,
    input.image.sha256,
    input.image.dhash,
    input.capturedAt,
    input.localDate,
    input.status,
    input.photoId,
    input.mealId,
    input.classification ?? null,
    input.confidence ?? null,
    input.estimate ? JSON.stringify(input.estimate) : null,
    input.aiAt ?? null,
    now,
  );
}

function toLocalItem(item: {
  id: string;
  name: string;
  quantity: number;
  unit: string;
  estimated_grams: number | null;
  calories_kcal: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  is_user_edited: boolean;
}): MealItemRecord {
  return {
    id: item.id,
    name: item.name,
    quantity: item.quantity,
    unit: item.unit,
    estimatedGrams: item.estimated_grams,
    caloriesKcal: item.calories_kcal,
    proteinG: item.protein_g,
    carbsG: item.carbs_g,
    fatG: item.fat_g,
    isUserEdited: item.is_user_edited,
  };
}
