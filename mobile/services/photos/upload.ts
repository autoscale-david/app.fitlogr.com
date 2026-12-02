import type { SQLiteDatabase } from "expo-sqlite";
import { File, Paths } from "expo-file-system";
import {
  AI_PHOTO_CONSENT_VERSION,
  PHOTO_LIMITS,
  chunkMealCluster,
  dedupeMealFrames,
  explicitPickReopens,
  mealPhotoIds,
  mergedMealMessage,
  type AnalyzePhotoResponse,
  type CheckHashesResponse,
  type Meal,
  type PhotoSource,
} from "@fitlogr/shared";
import { ApiError, OfflineError, SessionExpired, api } from "../api";
import { analysisErrorMessage } from "./analysisError";
import { debugLog } from "../engine/debugLog";
import { findLocalDuplicate } from "./dedup";
import { findLoggedMealContext, type LoggedMealPhoto } from "./group";
import { deviceTimeZone, localDateISO } from "../dates";
import { readMeal, readSetting, writeServerMeal, writeSetting, type MealItemRecord } from "../db";
import { persistDisplayUri } from "../engine/thumbs";
import { isDurablePhotoUri, resolveStoredPhotoUri } from "./displayUri";
import { SCAN_STATUS_ON_CONFLICT, buildStoredEstimate, photoVisionEstimate, type StoredPhotoEstimate } from "./storedEstimate";
import type { PreparedMealImage } from "./prepare";

export type ImportKind = "meal" | "not_meal" | "duplicate" | "skipped" | "offline" | "rate_limited" | "consent" | "error";

export type { StoredPhotoEstimate } from "./storedEstimate";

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
  /**
   * Set for an extra photo on a meal that already has a primary thumbnail.
   * Omitted for the primary photo so its file stays `{mealId}.jpg`.
   */
  thumbVariant?: string;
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
    const capturedMs = Date.parse(input.capturedAt);
    if (Number.isFinite(capturedMs)) {
      const context = await findLoggedMealContext(db, [{
        capturedAtMs: capturedMs,
        localDate: input.localDate,
        excludeAssetIds: [assetId],
        perceptualHash: image.dhash,
      }]);
      const contextPhotos = context ? await loadContextImages(context.photos) : [];
      if (context && contextPhotos.length > 0) {
        const grouped = await importPhotoGroup(db, {
          candidateMealId: context.mealId,
          held: new Set([assetId]),
          photos: [
            ...contextPhotos,
            {
              image,
              capturedAt: input.capturedAt,
              localDate: input.localDate,
              source: input.source,
              assetId,
              forceMeal: input.forceMeal,
              onDeviceVerdict: input.onDeviceVerdict,
              onDeviceLabels: input.onDeviceLabels,
              role: "new",
            },
          ],
        });
        return grouped.assets.find((item) => item.assetId === assetId)?.result ?? {
          kind: grouped.kind,
          message: grouped.message,
          retryAfterSeconds: grouped.retryAfterSeconds,
        };
      }
    }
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
    const storedImage = analyzed.meal ? await durablePrepared(image, analyzed.meal.id, assetId) : image;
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
        photoIds: mealPhotoIds(analyzed.meal),
        photoUrls: [storedImage.uri],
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
      image: storedImage,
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
    const message = analysisErrorMessage(error);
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


/** "fitlogr can analyze more photos in about 4 minutes." / "...in about 3 hours." */
export function rateLimitMessage(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  const when = minutes < 90 ? `${minutes} minute${minutes === 1 ? "" : "s"}` : `${Math.round(minutes / 60)} hours`;
  return `Photo analysis limit reached. fitlogr can analyze more photos in about ${when}.`;
}

export function capturedToday(date = new Date()): { capturedAt: string; localDate: string } {
  return { capturedAt: date.toISOString(), localDate: localDateISO(date) };
}

async function durablePrepared(image: PreparedMealImage, mealId: string, assetId: string): Promise<PreparedMealImage> {
  const stored = await persistDisplayUri(image.uri, mealId, assetId);
  return stored === image.uri ? image : { ...image, uri: stored };
}

function readablePhotoUri(uri: string): string {
  try {
    return resolveStoredPhotoUri(uri, Paths.document.uri || null) ?? uri;
  } catch {
    return uri;
  }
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
  let storedUri = input.image.uri;
  if (input.mealId && storedUri && !isDurablePhotoUri(storedUri)) {
    storedUri = await persistDisplayUri(storedUri, input.mealId, input.assetId);
  }
  const thumb = isDurablePhotoUri(storedUri) ? storedUri : null;
  await db.runAsync(
    `INSERT INTO local_media_assets (
       local_asset_id, uri, content_sha256, perceptual_hash, captured_at, capture_date, scan_status,
       remote_photo_id, meal_id, ai_classification, ai_confidence, ai_estimate_json, ai_at,
       thumb_uri, google_pending, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
     ON CONFLICT(local_asset_id) DO UPDATE SET
       uri = CASE
         WHEN excluded.uri LIKE 'meal-thumbs/%' OR instr(excluded.uri, '/meal-thumbs/') > 0 THEN excluded.uri
         WHEN local_media_assets.uri LIKE 'meal-thumbs/%' OR instr(COALESCE(local_media_assets.uri, ''), '/meal-thumbs/') > 0 THEN local_media_assets.uri
         ELSE excluded.uri
       END,
       content_sha256 = excluded.content_sha256,
       perceptual_hash = COALESCE(excluded.perceptual_hash, local_media_assets.perceptual_hash),
       captured_at = COALESCE(excluded.captured_at, local_media_assets.captured_at),
       capture_date = COALESCE(excluded.capture_date, local_media_assets.capture_date),
       scan_status = ${SCAN_STATUS_ON_CONFLICT},
       remote_photo_id = COALESCE(excluded.remote_photo_id, local_media_assets.remote_photo_id),
       meal_id = COALESCE(excluded.meal_id, local_media_assets.meal_id),
       ai_classification = COALESCE(excluded.ai_classification, local_media_assets.ai_classification),
       ai_confidence = COALESCE(excluded.ai_confidence, local_media_assets.ai_confidence),
       ai_estimate_json = COALESCE(excluded.ai_estimate_json, local_media_assets.ai_estimate_json),
       ai_at = COALESCE(excluded.ai_at, local_media_assets.ai_at),
       thumb_uri = COALESCE(excluded.thumb_uri, local_media_assets.thumb_uri),
       google_pending = 0,
       updated_at = excluded.updated_at`,
    input.assetId,
    storedUri,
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
    thumb,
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

export interface GroupPhotoInput {
  image: PreparedMealImage;
  capturedAt: string;
  localDate: string;
  source: PhotoSource;
  assetId: string;
  forceMeal?: boolean;
  onDeviceVerdict?: string;
  onDeviceLabels?: { id: string; confidence: number }[];
  role: "new" | "context";
  remotePhotoId?: string | null;
}

export interface GroupImportResult {
  kind: ImportKind;
  message: string;
  retryAfterSeconds?: number;
  assets: { assetId: string; result: ImportResult }[];
}

/**
 * Sends several photos in one vision call. The model keeps related foods as one meal and
 * saves unrelated foods as separate meals. Context photos are ones already logged, so a new
 * photo is attached only when the model groups it with them.
 * A meal the person already edited keeps their name, items, and calories. The new photo is still attached.
 */
export async function importPhotoGroup(
  db: SQLiteDatabase,
  input: { photos: GroupPhotoInput[]; candidateMealId?: string | null; held?: ReadonlySet<string> },
): Promise<GroupImportResult> {
  const fresh = input.photos.filter((photo) => photo.role === "new");
  const held = input.held ?? new Set<string>();
  if ((await readSetting(db, "ai_photo_consent_version")) !== AI_PHOTO_CONSENT_VERSION) {
    const message = "Agree to photo analysis before sending a meal photo.";
    return { kind: "consent", message, assets: fresh.map((photo) => ({ assetId: photo.assetId, result: { kind: "consent", message } })) };
  }
  const blocked = fresh.find((photo) => inFlight.has(photo.assetId) && !held.has(photo.assetId));
  if (blocked) {
    const message = "That photo is already being checked.";
    return { kind: "duplicate", message, assets: fresh.map((photo) => ({ assetId: photo.assetId, result: { kind: "duplicate", message } })) };
  }
  for (const photo of fresh) {
    if (!held.has(photo.assetId)) inFlight.add(photo.assetId);
  }
  try {
    const context = input.photos.filter((photo) => photo.role === "context").slice(0, PHOTO_LIMITS.maxMealPhotos - 1);
    const room = Math.max(1, PHOTO_LIMITS.maxMealPhotos - context.length);
    const ordered = [...context, ...fresh.slice(0, room)];
    const metadata = {
      ...(input.candidateMealId ? { candidate_meal_id: input.candidateMealId } : {}),
      photos: ordered.map((photo) => ({
        role: photo.role,
        content_sha256: photo.image.sha256,
        perceptual_hash: photo.image.dhash,
        captured_at: photo.capturedAt,
        local_date: photo.localDate,
        timezone: deviceTimeZone(),
        source: photo.source,
        force_meal: photo.role === "new" && photo.forceMeal === true,
        upload_to_google_photos: false,
        ...(photo.onDeviceVerdict ? { on_device_verdict: photo.onDeviceVerdict } : {}),
        ...(photo.onDeviceLabels ? { on_device_labels: photo.onDeviceLabels } : {}),
      })),
    };
    const analyzed = await api.uploadJpegs<AnalyzePhotoResponse>("/photos/analyze", metadata, ordered.map((photo) => photo.image.bytes));
    await persistGroupedMeals(db, analyzed, ordered);
    const assets = fresh.slice(0, room).map((photo) => {
      const index = ordered.findIndex((item) => item.assetId === photo.assetId && item.role === "new");
      return { assetId: photo.assetId, result: resultForGroupedPhoto(analyzed, ordered, photo, index, input.candidateMealId) };
    });
    for (const asset of assets) {
      const source = fresh.find((photo) => photo.assetId === asset.assetId);
      await debugLog(db, {
        area: "analysis",
        message: groupedAnalysisLogMessage(asset.result, source?.localDate ?? ""),
        detail: { assetId: asset.assetId, kind: asset.result.kind, mealId: asset.result.mealId ?? null, grouped: true },
      });
    }
    const lead = assets.find((item) => item.result.kind === "meal")?.result ?? assets[0]?.result;
    return { kind: lead?.kind ?? "error", message: lead?.message ?? "The photo could not be sent.", retryAfterSeconds: lead?.retryAfterSeconds, assets };
  } catch (error) {
    return groupFailure(db, fresh, error);
  } finally {
    for (const photo of fresh) {
      if (!held.has(photo.assetId)) inFlight.delete(photo.assetId);
    }
  }
}

export interface ClusterPhotoInput {
  image: PreparedMealImage;
  capturedAt: string;
  localDate: string;
  source: PhotoSource;
  assetId: string;
  forceMeal?: boolean;
  onDeviceVerdict?: string;
  onDeviceLabels?: { id: string; confidence: number }[];
}

/**
 * One scan batch: drop exact duplicates, then estimate each one-hour chunk together,
 * including photos already logged on a nearby meal when this phone still has the files.
 */
export async function importPreparedCluster(db: SQLiteDatabase, photos: readonly ClusterPhotoInput[]): Promise<GroupImportResult> {
  if ((await readSetting(db, "ai_photo_consent_version")) !== AI_PHOTO_CONSENT_VERSION) {
    const message = "Agree to photo analysis before sending a meal photo.";
    return { kind: "consent", message, assets: photos.map((photo) => ({ assetId: photo.assetId, result: { kind: "consent", message } })) };
  }
  const assets: { assetId: string; result: ImportResult }[] = [];
  const pending: (ClusterPhotoInput & { id: string; capturedAtMs: number; contentSha256: string; perceptualHash: string | null })[] = [];
  for (const photo of photos) {
    const capturedAtMs = Date.parse(photo.capturedAt);
    const localMatch = await findLocalDuplicate(db, {
      assetId: photo.assetId,
      sha256: photo.image.sha256,
      dhash: photo.image.dhash,
      capturedAt: photo.capturedAt,
      localDate: photo.localDate,
      forceMeal: photo.forceMeal,
    });
    if (localMatch) {
      if (!localMatch.preserveExistingRow) {
        const status = localMatch.kind === "duplicate" ? "duplicate" : localMatch.kind === "skipped" ? "excluded" : "ignore";
        await remember(db, {
          assetId: photo.assetId,
          image: photo.image,
          capturedAt: photo.capturedAt,
          localDate: photo.localDate,
          status,
          photoId: localMatch.remotePhotoId,
          mealId: localMatch.mealId,
        });
      }
      assets.push({
        assetId: photo.assetId,
        result: { kind: localMatch.kind, message: localMatch.message, mealId: localMatch.mealId, remotePhotoId: localMatch.remotePhotoId },
      });
      continue;
    }
    if (!Number.isFinite(capturedAtMs)) {
      assets.push({ assetId: photo.assetId, result: { kind: "error", message: "That photo has no capture time." } });
      continue;
    }
    pending.push({ ...photo, id: photo.assetId, capturedAtMs, contentSha256: photo.image.sha256, perceptualHash: photo.image.dhash });
  }
  const { kept, dropped } = dedupeMealFrames(pending);
  for (const drop of dropped) {
    const message = "That meal photo is already logged.";
    await remember(db, {
      assetId: drop.frame.assetId,
      image: drop.frame.image,
      capturedAt: drop.frame.capturedAt,
      localDate: drop.frame.localDate,
      status: "duplicate",
      photoId: null,
      mealId: null,
    });
    assets.push({ assetId: drop.frame.assetId, result: { kind: "duplicate", message } });
  }
  if (kept.length === 0) {
    const lead = assets[0]?.result;
    return { kind: lead?.kind ?? "duplicate", message: lead?.message ?? "That meal photo is already logged.", assets };
  }
  const context = await findLoggedMealContext(
    db,
    kept.map((photo) => ({
      capturedAtMs: photo.capturedAtMs,
      localDate: photo.localDate,
      excludeAssetIds: kept.map((item) => item.assetId),
      perceptualHash: photo.perceptualHash,
    })),
  );
  const contextPhotos = context ? (await loadContextImages(context.photos)).slice(0, PHOTO_LIMITS.maxMealPhotos - 1) : [];
  const chunks = chunkMealCluster(kept, Math.max(1, PHOTO_LIMITS.maxMealPhotos - contextPhotos.length));
  for (const chunk of chunks) {
    const grouped = await importPhotoGroup(db, {
      candidateMealId: contextPhotos.length > 0 ? context?.mealId : undefined,
      photos: [
        ...contextPhotos,
        ...chunk.map((photo) => ({
          image: photo.image,
          capturedAt: photo.capturedAt,
          localDate: photo.localDate,
          source: photo.source,
          assetId: photo.assetId,
          forceMeal: photo.forceMeal,
          onDeviceVerdict: photo.onDeviceVerdict,
          onDeviceLabels: photo.onDeviceLabels,
          role: "new" as const,
        })),
      ],
    });
    const loggedSomething = assets.some((item) => item.result.kind === "meal");
    if ((grouped.kind === "rate_limited" || grouped.kind === "consent") && !loggedSomething) {
      return {
        kind: grouped.kind === "consent" ? "consent" : "rate_limited",
        message: grouped.message,
        retryAfterSeconds: grouped.retryAfterSeconds,
        assets: [],
      };
    }
    assets.push(...grouped.assets);
    if (grouped.kind === "rate_limited" || grouped.kind === "consent") break;
  }
  const lead = assets.find((item) => item.result.kind === "meal")?.result ?? assets[0]?.result;
  return { kind: lead?.kind ?? "error", message: lead?.message ?? "The photo could not be sent.", assets };
}

async function loadContextImages(photos: readonly LoggedMealPhoto[]): Promise<GroupPhotoInput[]> {
  const loaded: GroupPhotoInput[] = [];
  for (const photo of photos) {
    if (!photo.sha256 || !photo.capturedAt || !photo.localDate) continue;
    const sources = [photo.uri, photo.thumbUri].filter((uri): uri is string => Boolean(uri));
    let bytes: Uint8Array | null = null;
    let sourceUri: string | null = null;
    for (const candidate of sources) {
      try {
        const read = await new File(readablePhotoUri(candidate)).bytes();
        if (read.byteLength === 0) continue;
        bytes = read;
        sourceUri = candidate;
        break;
      } catch {
        continue;
      }
    }
    if (!bytes || !sourceUri) continue;
    loaded.push({
      image: { uri: sourceUri, bytes, sha256: photo.sha256, dhash: photo.dhash, width: 0, height: 0 },
      capturedAt: photo.capturedAt,
      localDate: photo.localDate,
      source: "device_library",
      assetId: photo.assetId,
      role: "context",
      remotePhotoId: photo.remotePhotoId,
    });
  }
  return loaded;
}

async function persistGroupedMeals(db: SQLiteDatabase, analyzed: AnalyzePhotoResponse, photos: readonly GroupPhotoInput[]): Promise<void> {
  const durablePhotos = await Promise.all(
    photos.map(async (photo, index) => {
      const assigned = assignmentFor(analyzed, index, photo);
      if (!assigned.mealId || isDurablePhotoUri(photo.image.uri)) return photo;
      const stored = await persistDisplayUri(photo.image.uri, assigned.mealId, photo.assetId);
      return stored === photo.image.uri ? photo : { ...photo, image: { ...photo.image, uri: stored } };
    }),
  );
  const meals = analyzed.meals?.length ? analyzed.meals : analyzed.meal ? [analyzed.meal] : [];
  const seen = new Set<string>();
  for (const meal of meals) {
    if (seen.has(meal.id)) continue;
    seen.add(meal.id);
    await saveGroupedMeal(db, meal, durablePhotos, analyzed);
  }
  for (const photo of durablePhotos) {
    if (photo.role !== "new") continue;
    const index = photos.findIndex((item) => item.assetId === photo.assetId && item.role === "new");
    const assigned = assignmentFor(analyzed, index, photo);
    const remote = remoteIdFor(analyzed, photo);
    const mealId = assigned.outcome === "not_meal" ? null : assigned.mealId;
    const meal = mealId ? mealById(analyzed, mealId) : null;
    const own = index >= 0 ? photoVisionEstimate(analyzed, index) : undefined;
    const estimate = buildStoredEstimate(analyzed, meal, index >= 0 ? index : undefined);
    await remember(db, {
      assetId: photo.assetId,
      image: photo.image,
      capturedAt: photo.capturedAt,
      localDate: photo.localDate,
      status: assigned.outcome === "not_meal" ? "ignore" : assigned.outcome === "duplicate" ? "duplicate" : "meal",
      photoId: remote,
      mealId,
      classification: assigned.outcome === "not_meal" ? (own?.kind ?? analyzed.classification ?? "ignore") : "meal",
      confidence: own?.confidence ?? estimate?.confidence ?? null,
      estimate,
      aiAt: new Date().toISOString(),
    });
  }
}

/**
 * Keeps a manual edit that is only on this phone.
 * The server also refuses to replace a meal once `is_user_edited` is set, and still links the new photo.
 */
async function saveGroupedMeal(
  db: SQLiteDatabase,
  meal: Meal,
  photos: readonly GroupPhotoInput[],
  analyzed: AnalyzePhotoResponse,
): Promise<void> {
  const ids = mealPhotoIds(meal);
  const urls = ids.map((id) => localUriFor(id, analyzed, photos)).filter((uri): uri is string => Boolean(uri));
  const local = await readMeal(db, meal.id);
  if (local?.badge === "edited") {
    await writeServerMeal(db, {
      id: local.id,
      localDate: local.localDate,
      name: local.name,
      eatenAt: local.eatenAt,
      caloriesKcal: local.caloriesKcal,
      proteinG: local.proteinG,
      carbsG: local.carbsG,
      fatG: local.fatG,
      badge: "edited",
      photoId: local.photoId ?? meal.photo_id,
      photoIds: ids.length > 0 ? ids : local.photoIds,
      photoUrls: urls.length > 0 ? urls : local.photoUrls,
      mealType: meal.meal_type,
      timezone: meal.timezone,
      isUserEdited: true,
      updatedAt: meal.updated_at,
      items: local.items,
    });
    return;
  }
  await writeServerMeal(db, {
    id: meal.id,
    localDate: meal.local_date,
    name: meal.name,
    eatenAt: meal.eaten_at,
    caloriesKcal: meal.calories_kcal,
    proteinG: meal.protein_g,
    carbsG: meal.carbs_g,
    fatG: meal.fat_g,
    badge: meal.is_user_edited ? "edited" : "ai",
    photoId: meal.photo_id,
    photoIds: ids,
    photoUrls: urls.length > 0 ? urls : undefined,
    mealType: meal.meal_type,
    timezone: meal.timezone,
    isUserEdited: meal.is_user_edited,
    updatedAt: meal.updated_at,
    items: meal.items.filter((item) => !item.deleted_at).map(toLocalItem),
  });
}

/** Analysis-log line for a grouped save. A merge keeps the "Merged with ..." message. */
export function groupedAnalysisLogMessage(result: ImportResult, localDate: string): string {
  if (result.kind !== "meal") return result.message;
  if (result.message.startsWith("Merged with ")) return result.message;
  if (result.name) return `Meal on ${localDate}: ${result.name} (${Math.round(result.kcal ?? 0)} kcal)`;
  return result.message;
}

/** Scan-log line written next to the grouped analysis line. */
export function scanLoggedMealLine(result: ImportResult, localDate: string): string {
  const detail = groupedAnalysisLogMessage(result, localDate);
  return detail ? `Scan logged a meal on ${localDate}. ${detail}` : `Scan logged a meal on ${localDate}`;
}

function resultForGroupedPhoto(
  analyzed: AnalyzePhotoResponse,
  photos: readonly GroupPhotoInput[],
  photo: GroupPhotoInput,
  index: number,
  candidateMealId?: string | null,
): ImportResult {
  const assigned = assignmentFor(analyzed, index, photo);
  const remote = remoteIdFor(analyzed, photo);
  const meal = assigned.mealId ? mealById(analyzed, assigned.mealId) : null;
  const own = photoVisionEstimate(analyzed, index);
  const estimate = buildStoredEstimate(analyzed, meal, index);
  const shared = {
    remotePhotoId: remote,
    mealId: assigned.mealId,
    name: meal?.name,
    kcal: estimate?.kcal ?? meal?.calories_kcal,
    classification: (assigned.outcome === "not_meal" ? own?.kind ?? analyzed.classification ?? "ignore" : "meal") as ImportResult["classification"],
    confidence: own?.confidence ?? estimate?.confidence ?? null,
    estimate,
  };
  if (assigned.outcome === "duplicate") return { kind: "duplicate", message: "That meal photo is already logged.", ...shared };
  if (assigned.outcome === "not_meal") {
    const workout = (own?.kind ?? analyzed.classification) === "workout";
    return { kind: "not_meal", message: workout ? "Workout photo recorded." : "That doesn't look like a meal, so it wasn't added.", ...shared };
  }
  const primary = meal?.photo_id && remote && meal.photo_id === remote;
  const merged = Boolean(candidateMealId && assigned.mealId === candidateMealId && meal?.name);
  return {
    kind: "meal",
    message: merged && meal?.name ? mergedMealMessage(meal.name) : meal ? `Logged ${meal.name}.` : "Meal photo analyzed.",
    ...shared,
    ...(primary ? {} : { thumbVariant: photo.assetId }),
  };
}

function mealById(analyzed: AnalyzePhotoResponse, mealId: string): Meal | null {
  return (analyzed.meals ?? []).find((item) => item.id === mealId) ?? (analyzed.meal?.id === mealId ? analyzed.meal : null);
}

function assignmentFor(
  analyzed: AnalyzePhotoResponse,
  index: number,
  photo: GroupPhotoInput,
): { mealId: string | null; outcome: "meal" | "attached" | "not_meal" | "duplicate" } {
  const group = analyzed.groups?.find((entry) => entry.photo_indexes.includes(index));
  if (group) return { mealId: group.meal_id, outcome: group.outcome };
  if (photo.role === "context") return { mealId: analyzed.meal?.id ?? null, outcome: "attached" };
  if (analyzed.outcome === "duplicate") return { mealId: analyzed.meal?.id ?? null, outcome: "duplicate" };
  if (analyzed.outcome === "not_meal") return { mealId: null, outcome: "not_meal" };
  return { mealId: analyzed.meal?.id ?? null, outcome: "meal" };
}

function remoteIdFor(analyzed: AnalyzePhotoResponse, photo: GroupPhotoInput): string | null {
  return (
    analyzed.photos?.find((item) => item.content_sha256 === photo.image.sha256)?.id ??
    (analyzed.photo.content_sha256 === photo.image.sha256 ? analyzed.photo.id : photo.remotePhotoId ?? null)
  );
}

function localUriFor(id: string, analyzed: AnalyzePhotoResponse, photos: readonly GroupPhotoInput[]): string | null {
  const ref = analyzed.photos?.find((item) => item.id === id) ?? (analyzed.photo.id === id ? analyzed.photo : null);
  if (ref) {
    const local = photos.find((photo) => photo.image.sha256 === ref.content_sha256);
    if (local) return local.image.uri;
  }
  return photos.find((photo) => photo.remotePhotoId === id)?.image.uri ?? null;
}

async function groupFailure(db: SQLiteDatabase, fresh: readonly GroupPhotoInput[], error: unknown): Promise<GroupImportResult> {
  if (error instanceof OfflineError) {
    for (const photo of fresh) {
      await remember(db, {
        assetId: photo.assetId,
        image: photo.image,
        capturedAt: photo.capturedAt,
        localDate: photo.localDate,
        status: "pending",
        photoId: null,
        mealId: null,
      });
    }
    const message = "You're offline. fitlogr will send this photo when you reconnect.";
    return { kind: "offline", message, assets: fresh.map((photo) => ({ assetId: photo.assetId, result: { kind: "offline", message } })) };
  }
  if (error instanceof SessionExpired) throw error;
  if (error instanceof ApiError && error.status === 429) {
    const wait = error.retryAfterSeconds ?? 60;
    const message = rateLimitMessage(wait);
    return {
      kind: "rate_limited",
      message,
      retryAfterSeconds: wait,
      assets: fresh.map((photo) => ({ assetId: photo.assetId, result: { kind: "rate_limited", message, retryAfterSeconds: wait } })),
    };
  }
  if (error instanceof ApiError && error.code === "AI_CONSENT_REQUIRED") {
    await writeSetting(db, "ai_photo_consent_pending", "1");
    const message = "Agree to photo analysis before sending a meal photo.";
    return { kind: "consent", message, assets: fresh.map((photo) => ({ assetId: photo.assetId, result: { kind: "consent", message } })) };
  }
  const message = analysisErrorMessage(error);
  for (const photo of fresh) {
    await remember(db, {
      assetId: photo.assetId,
      image: photo.image,
      capturedAt: photo.capturedAt,
      localDate: photo.localDate,
      status: "error",
      photoId: null,
      mealId: null,
    });
  }
  return { kind: "error", message, assets: fresh.map((photo) => ({ assetId: photo.assetId, result: { kind: "error", message } })) };
}
