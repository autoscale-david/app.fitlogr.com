import {
  AnalyzePhotoGroupSchema,
  AnalyzePhotoMetadataSchema,
  PHOTO_LIMITS,
  publishedEstimate,
  atwaterWarning,
  dedupeMealFrames,
  explicitPickReopens,
  foodsFromOtherMeals,
  formatLocalCaptureLabel,
  isConfirmedMeal,
  matchHash,
  peopleDominantWithoutFood,
  mealTypeForCapture,
  totalsFromVisionItems,
  type AnalyzeGroupPhoto,
  type AnalyzePhotoResponse,
  type CheckHashItem,
  type CheckHashesResponse,
  type GooglePhotoStatus,
  type KnownPhotoHash,
  type MealVision,
  type MealVisionItem,
  type PhotoExcludeResponse,
  type PhotoUnexcludeResponse,
  type PhotoReference,
  type PhotoStatus,
  type PhotoUrlResponse,
} from "@fitlogr/shared";
import { VisionFailed, analyzeMealGroupVision, analyzeMealVision, visionConfigFromEnv, type VisionAttempt } from "../ai/openrouter";
import { visionLimits } from "../config";
import { getGoogleConnection } from "../db/accounts";
import { getMeal } from "../db/meals";
import { recomputeDailyIntake } from "../db/summaries";
import type { Env } from "../env";
import { fetchMealPhotoUrl, uploadMealPhoto, urlExpiresAt } from "../google-photos/library";
import { GOOGLE_RECONNECT } from "../google-photos/tokens";
import { ApiError } from "../http";
import { nowIso, uuidv7 } from "../ids";
import type { AppDeps } from "../types";

export class RateLimitError extends ApiError {
  readonly retryAfter: number;

  constructor(retryAfter = 60) {
    super(429, "RATE_LIMITED", "Too many meal photos today. Try again later.");
    this.retryAfter = retryAfter;
  }
}

interface PhotoRow {
  id: string;
  content_sha256: string;
  status: PhotoStatus;
  is_meal: number;
  google_media_item_id: string | null;
  google_status: GooglePhotoStatus;
  duplicate_of_photo_id: string | null;
  local_date: string;
  timezone: string;
}

export async function checkPhotoHashes(db: D1Database, userId: string, items: CheckHashItem[]): Promise<CheckHashesResponse> {
  const known = await loadKnown(db, userId, items.map((item) => item.content_sha256));
  return { results: items.map((item) => matchHash(item, known)) };
}

export async function analyzeUploadedPhoto(
  db: D1Database,
  env: Env,
  deps: AppDeps,
  userId: string,
  file: { bytes: Uint8Array; type: string },
  metadataRaw: unknown,
): Promise<{ status: 200 | 201; body: AnalyzePhotoResponse }> {
  await requireConsent(db, userId);
  if (file.bytes.byteLength > PHOTO_LIMITS.maxImageBytes) {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "Photo must be 2 MB or smaller");
  }
  if (!isJpeg(file)) throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Photo must be a JPEG");
  const parsed = AnalyzePhotoMetadataSchema.safeParse(metadataRaw);
  if (!parsed.success) throw new ApiError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid photo");
  const metadata = parsed.data;
  const actualHash = await sha256Hex(file.bytes);
  if (actualHash !== metadata.content_sha256) throw new ApiError(400, "VALIDATION_ERROR", "Photo hash does not match");

  const now = deps.now();
  const known = await loadKnown(db, userId, [metadata.content_sha256]);
  const match = matchHash(metadata, known);
  const reopenedPhotoId = reopenedNonMealId(match, metadata, known);
  // Analyze Now clears an earlier exclusion, then estimates the photo again.
  if (match.status === "excluded" && match.photo_id && explicitPickReopens(match.status, metadata.force_meal === true)) {
    await unexcludePhoto(db, userId, match.photo_id, now);
  } else if (!reopenedPhotoId && match.status !== "new" && match.photo_id && !explicitPickReopens(match.status, metadata.force_meal === true)) {
    return duplicateResult(db, userId, metadata, match.photo_id, match.status, now);
  }

  await enforceRateLimit(db, userId, now, visionLimits(env));
  const photoId =
    reopenedPhotoId ??
    (metadata.client_photo_id && /^[A-Za-z0-9_-]{8,80}$/.test(metadata.client_photo_id) ? metadata.client_photo_id : uuidv7(now.getTime()));
  const config = visionConfigFromEnv(env);
  const forceMeal = metadata.force_meal === true;
  let analysis: MealVision;
  let attempts: VisionAttempt[];
  try {
    const vision = await analyzeMealVision(deps.fetch, config, file.bytes, {
      forceMeal,
      capturedLocal: formatLocalCaptureLabel(metadata.captured_at, metadata.timezone),
    });
    analysis = withLocalMealType(withForcedMeal(vision.analysis, forceMeal), metadata.captured_at, metadata.timezone);
    attempts = vision.attempts;
  } catch (error) {
    if (error instanceof VisionFailed) {
      await logAttempts(db, userId, error.attempts, photoId, now);
      throw error;
    }
    throw error;
  }
  await logAttempts(db, userId, attempts, photoId, now);

  const stamp = nowIso(now);
  const deviceId = await ownedDevice(db, userId, metadata.device_id);
  if (!isConfirmedMeal(analysis, forceMeal)) {
    await insertPhoto(db, {
      id: photoId,
      replaceId: reopenedPhotoId,
      userId,
      deviceId,
      metadata,
      status: "analyzed_non_meal",
      isMeal: false,
      confidence: analysis.confidence,
      mediaItemId: null,
      albumId: null,
      googleStatus: "none",
      duplicateOf: null,
      stamp,
      analysis,
    });
    const estimate = publishedEstimate(analysis);
    return {
      status: 200,
      body: {
        outcome: "not_meal",
        classification: analysis.classification,
        estimate,
        photo: await photoReference(db, userId, photoId),
        meal: null,
      },
    };
  }

  const items = analysis.items.length > 0 ? analysis.items : [placeholderItem(analysis)];
  const totals = totalsFromVisionItems(items);
  const mealName = (analysis.meal_name || "Meal").slice(0, 120);
  let mediaItemId: string | null = null;
  let albumId: string | null = null;
  let googleStatus: GooglePhotoStatus = "none";
  let reconnect = false;
  if (await shouldUploadAlbum(db, userId, metadata.upload_to_google_photos)) {
    try {
      const uploaded = await uploadMealPhoto(
        db,
        env,
        userId,
        deps.fetch,
        now,
        file.bytes,
        `${mealName} — ${totals.calories_kcal} kcal (fitlogr estimate)`,
        `fitlogr-${photoId}.jpg`,
      );
      mediaItemId = uploaded.mediaItemId;
      albumId = uploaded.albumId;
      googleStatus = "uploaded";
    } catch (error) {
      if (error instanceof ApiError && error.code === "GOOGLE_QUOTA_EXCEEDED") googleStatus = "quota_exceeded";
      else if (error instanceof ApiError && error.code === GOOGLE_RECONNECT) {
        googleStatus = "failed";
        reconnect = true;
      } else if (error instanceof ApiError && error.code === "GOOGLE_UPSTREAM_ERROR") googleStatus = "failed";
      else throw error;
    }
  }

  const notes = [analysis.notes, atwaterWarning(items)].filter((note): note is string => Boolean(note)).join(" ").slice(0, 500);
  const mealId = uuidv7(now.getTime() + 1);
  await insertPhoto(db, {
    id: photoId,
    replaceId: reopenedPhotoId,
    userId,
    deviceId,
    metadata,
    status: "analyzed_meal",
    isMeal: true,
    confidence: analysis.confidence,
    mediaItemId,
    albumId,
    googleStatus,
    duplicateOf: null,
    stamp,
    analysis,
  });
  await db
    .prepare(
      `INSERT INTO meals (
         id, user_id, photo_id, name, meal_type, eaten_at, local_date, timezone,
         calories_kcal, protein_g, carbs_g, fat_g, ai_confidence, ai_notes,
         is_ai_estimate, is_user_edited, user_edited_at, created_at, updated_at, deleted_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, NULL, ?, ?, NULL)`,
    )
    .bind(
      mealId,
      userId,
      photoId,
      mealName,
      analysis.suggested_meal_type ?? "meal",
      metadata.captured_at,
      metadata.local_date,
      metadata.timezone,
      totals.calories_kcal,
      totals.protein_g,
      totals.carbs_g,
      totals.fat_g,
      analysis.confidence,
      notes || null,
      stamp,
      stamp,
    )
    .run();
  let offset = 2;
  for (const item of items) {
    await db
      .prepare(
        `INSERT INTO meal_items (
           id, meal_id, user_id, sort_order, name, quantity, unit, estimated_grams,
           calories_kcal, protein_g, carbs_g, fat_g, confidence, is_user_edited, created_at, updated_at, deleted_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, NULL)`,
      )
      .bind(
        uuidv7(now.getTime() + offset),
        mealId,
        userId,
        offset - 2,
        item.name,
        item.quantity,
        item.unit,
        item.estimated_grams,
        item.calories_kcal,
        item.protein_g,
        item.carbs_g,
        item.fat_g,
        item.confidence,
        stamp,
        stamp,
      )
      .run();
    offset += 1;
  }
  await linkMealPhoto(db, mealId, photoId, 0, stamp);
  await recomputeDailyIntake(db, userId, metadata.local_date, metadata.timezone, stamp);
  // The meal is saved either way. The app keeps the photo id so it can retry the album upload after a reconnect.
  return {
    status: 201,
    body: {
      outcome: "meal",
      classification: analysis.classification,
      estimate: publishedEstimate(analysis),
      photo: await photoReference(db, userId, photoId),
      meal: await getMeal(db, userId, mealId),
      ...(reconnect ? { google_reconnect_required: true } : {}),
    },
  };
}

export async function freshPhotoUrl(db: D1Database, env: Env, deps: AppDeps, userId: string, photoId: string): Promise<PhotoUrlResponse> {
  const row = await ownedPhoto(db, userId, photoId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Photo not found");
  if (!row.google_media_item_id) {
    return { photo_id: photoId, status: "unavailable", url: null, expires_at: null };
  }
  const now = deps.now();
  const lookedUp = await fetchMealPhotoUrl(db, env, userId, deps.fetch, now, row.google_media_item_id);
  if ("missing" in lookedUp) {
    await db
      .prepare("UPDATE photos SET google_status = 'missing', updated_at = ? WHERE id = ? AND user_id = ?")
      .bind(nowIso(now), photoId, userId)
      .run();
    return { photo_id: photoId, status: "missing", url: null, expires_at: null };
  }
  if ("quota" in lookedUp) {
    // Usually Google's request-rate limit on lookups, which passes. The stored photo status is left alone.
    return { photo_id: photoId, status: "quota_exceeded", url: null, expires_at: null };
  }
  return { photo_id: photoId, status: "ok", url: lookedUp.url, expires_at: urlExpiresAt(now) };
}

/**
 * Re-sends a meal photo whose album upload failed (Google outage, rate limit, revoked access).
 * The bytes must be the same JPEG that was analyzed, so the stored SHA-256 still matches.
 */
export async function retryGoogleUpload(
  db: D1Database,
  env: Env,
  deps: AppDeps,
  userId: string,
  photoId: string,
  file: { bytes: Uint8Array; type: string },
): Promise<PhotoReference> {
  const row = await ownedPhoto(db, userId, photoId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Photo not found");
  if (row.google_media_item_id) throw new ApiError(409, "CONFLICT", "Photo is already in Google Photos");
  if (row.status !== "analyzed_meal") throw new ApiError(409, "CONFLICT", "Only meal photos are saved to Google Photos");
  if (file.bytes.byteLength > PHOTO_LIMITS.maxImageBytes) throw new ApiError(413, "PAYLOAD_TOO_LARGE", "Photo must be 2 MB or smaller");
  if (!isJpeg(file)) throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Photo must be a JPEG");
  if ((await sha256Hex(file.bytes)) !== row.content_sha256) throw new ApiError(400, "VALIDATION_ERROR", "Photo does not match");
  const now = deps.now();
  const meal = await db
    .prepare("SELECT name, calories_kcal FROM meals WHERE photo_id = ? AND user_id = ? AND deleted_at IS NULL")
    .bind(photoId, userId)
    .first<{ name: string; calories_kcal: number }>();
  const description = meal ? `${meal.name} — ${meal.calories_kcal} kcal (fitlogr estimate)` : "fitlogr meal";
  let googleStatus: GooglePhotoStatus = "failed";
  try {
    const uploaded = await uploadMealPhoto(db, env, userId, deps.fetch, now, file.bytes, description, `fitlogr-${photoId}.jpg`);
    await db
      .prepare(
        `UPDATE photos SET google_media_item_id = ?, google_album_id = ?, google_status = 'uploaded', updated_at = ?
         WHERE id = ? AND user_id = ?`,
      )
      .bind(uploaded.mediaItemId, uploaded.albumId, nowIso(now), photoId, userId)
      .run();
    return photoReference(db, userId, photoId);
  } catch (error) {
    if (error instanceof ApiError && error.code === "GOOGLE_QUOTA_EXCEEDED") googleStatus = "quota_exceeded";
    await db
      .prepare("UPDATE photos SET google_status = ?, updated_at = ? WHERE id = ? AND user_id = ?")
      .bind(googleStatus, nowIso(now), photoId, userId)
      .run();
    throw error;
  }
}

export async function excludePhoto(db: D1Database, userId: string, photoId: string, now: Date): Promise<PhotoExcludeResponse> {
  const row = await ownedPhoto(db, userId, photoId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Photo not found");
  const stamp = nowIso(now);
  const meal = await mealForPhoto(db, userId, photoId);
  const photoIds = new Set<string>([photoId]);
  if (meal) {
    const linked = await db
      .prepare("SELECT photo_id FROM meal_photos WHERE meal_id = ?")
      .bind(meal.id)
      .all<{ photo_id: string }>();
    for (const row of linked.results) photoIds.add(row.photo_id);
    if (meal.photo_id) photoIds.add(meal.photo_id);
  }
  for (const id of photoIds) {
    await db
      .prepare(
        `INSERT INTO photo_exclusions (user_id, photo_id, content_sha256, reason, created_at)
         SELECT user_id, id, content_sha256, 'not_meal', ?
         FROM photos WHERE user_id = ? AND id = ? AND deleted_at IS NULL
         ON CONFLICT(user_id, photo_id) DO UPDATE SET
           content_sha256 = excluded.content_sha256,
           reason = excluded.reason,
           created_at = excluded.created_at`,
      )
      .bind(stamp, userId, id)
      .run();
    await db
      .prepare("UPDATE photos SET status = 'excluded', is_meal = 0, updated_at = ? WHERE id = ? AND user_id = ?")
      .bind(stamp, id, userId)
      .run();
  }
  if (meal) {
    await db
      .prepare("UPDATE meals SET deleted_at = ?, updated_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL")
      .bind(stamp, stamp, meal.id, userId)
      .run();
    await db
      .prepare("UPDATE meal_items SET deleted_at = ?, updated_at = ? WHERE meal_id = ? AND user_id = ? AND deleted_at IS NULL")
      .bind(stamp, stamp, meal.id, userId)
      .run();
    await recomputeDailyIntake(db, userId, meal.local_date, meal.timezone, stamp);
  }
  return { photo_id: photoId, status: "excluded", meal_id: meal?.id ?? null };
}

/** Drops an exclusion so the same JPEG can be estimated again. The excluded photo row is removed; its hash is free. */
export async function unexcludePhoto(db: D1Database, userId: string, photoId: string, now: Date): Promise<PhotoUnexcludeResponse> {
  const row = await ownedPhoto(db, userId, photoId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Photo not found");
  await db.prepare("DELETE FROM photo_exclusions WHERE user_id = ? AND photo_id = ?").bind(userId, photoId).run();
  if (row.status === "excluded") {
    await db.prepare("DELETE FROM meal_photos WHERE photo_id = ?").bind(photoId).run();
    await db.prepare("UPDATE meals SET photo_id = NULL, updated_at = ? WHERE user_id = ? AND photo_id = ?").bind(nowIso(now), userId, photoId).run();
    await db.prepare("UPDATE photos SET duplicate_of_photo_id = NULL WHERE user_id = ? AND duplicate_of_photo_id = ?").bind(userId, photoId).run();
    await db.prepare("DELETE FROM photos WHERE id = ? AND user_id = ? AND status = 'excluded'").bind(photoId, userId).run();
  }
  return { photo_id: photoId, status: "cleared" };
}

/**
 * Absent keeps today's album upload. True uploads only when the stored token has a Photos scope.
 * False never calls Google Photos.
 */
async function shouldUploadAlbum(db: D1Database, userId: string, flag: boolean | undefined): Promise<boolean> {
  if (flag === false) return false;
  if (flag !== true) return true;
  const connection = await getGoogleConnection(db, userId);
  return connection.status === "active" && connection.scopes.some((scope) => scope.includes("photoslibrary"));
}

async function duplicateResult(
  db: D1Database,
  userId: string,
  metadata: { content_sha256: string; perceptual_hash?: string | null; captured_at: string; local_date: string; timezone: string; source?: "device_library" | "google_picker" | "manual"; device_id?: string },
  photoId: string,
  status: string,
  now: Date,
): Promise<{ status: 200; body: AnalyzePhotoResponse }> {
  const existing = await ownedPhoto(db, userId, photoId);
  if (existing && existing.content_sha256 !== metadata.content_sha256) {
    const stamp = nowIso(now);
    await insertPhoto(db, {
      id: uuidv7(now.getTime()),
      userId,
      deviceId: await ownedDevice(db, userId, metadata.device_id),
      metadata,
      status: "duplicate",
      isMeal: false,
      confidence: null,
      mediaItemId: null,
      albumId: null,
      googleStatus: "none",
      duplicateOf: photoId,
      stamp,
    });
  }
  const meal = await mealForPhoto(db, userId, photoId);
  return {
    status: 200,
    body: {
      outcome: status === "non_meal" ? "not_meal" : "duplicate",
      photo: await photoReference(db, userId, photoId),
      meal: meal ? await getMeal(db, userId, meal.id) : null,
    },
  };
}

async function enforceRateLimit(
  db: D1Database,
  userId: string,
  now: Date,
  limits: { daily: number; burst: number },
): Promise<void> {
  const dayWindowMs = 24 * 60 * 60 * 1000;
  const daily = await countVision(db, userId, now, dayWindowMs, limits.daily);
  const burst = await countVision(db, userId, now, PHOTO_LIMITS.burstWindowMs, limits.burst);
  if (daily.count < limits.daily && burst.count < limits.burst) return;
  await insertAi(db, {
    userId,
    model: "rate-limit",
    fallbackUsed: false,
    promptTokens: null,
    completionTokens: null,
    estimatedCostUsd: null,
    latencyMs: 0,
    status: "rate_limited",
    relatedEntityId: null,
    now,
  });
  const waits = [
    daily.count >= limits.daily ? daily.retryAfterSeconds : 0,
    burst.count >= limits.burst ? burst.retryAfterSeconds : 0,
  ];
  throw new RateLimitError(Math.max(1, ...waits));
}

/** Vision calls in the window, and how long until the call that holds the limit leaves it. */
async function countVision(
  db: D1Database,
  userId: string,
  now: Date,
  windowMs: number,
  limit: number,
): Promise<{ count: number; retryAfterSeconds: number }> {
  const since = new Date(now.getTime() - windowMs).toISOString();
  const count = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM ai_requests
       WHERE user_id = ? AND request_type = 'meal_vision' AND status != 'rate_limited' AND created_at >= ?`,
    )
    .bind(userId, since)
    .first<{ n: number }>();
  const n = count?.n ?? 0;
  if (n < limit) return { count: n, retryAfterSeconds: 0 };
  const blocking = await db
    .prepare(
      `SELECT created_at FROM ai_requests
       WHERE user_id = ? AND request_type = 'meal_vision' AND status != 'rate_limited' AND created_at >= ?
       ORDER BY created_at DESC LIMIT 1 OFFSET ?`,
    )
    .bind(userId, since, limit - 1)
    .first<{ created_at: string }>();
  const leavesAt = blocking ? Date.parse(blocking.created_at) + windowMs : now.getTime() + windowMs;
  return { count: n, retryAfterSeconds: Math.max(1, Math.ceil((leavesAt - now.getTime()) / 1000)) };
}

async function requireConsent(db: D1Database, userId: string): Promise<void> {
  const row = await db
    .prepare("SELECT ai_consent_accepted_at FROM user_settings WHERE user_id = ?")
    .bind(userId)
    .first<{ ai_consent_accepted_at: string | null }>();
  if (!row?.ai_consent_accepted_at) {
    throw new ApiError(403, "AI_CONSENT_REQUIRED", "Agree to meal photo analysis before sending a photo");
  }
}

async function loadKnown(db: D1Database, userId: string, hashes: string[]): Promise<KnownPhotoHash[]> {
  const recent = await db
    .prepare(
      `       SELECT p.id, p.content_sha256, p.perceptual_hash, p.status, p.captured_at, m.id AS meal_id
       FROM photos p
       LEFT JOIN meal_photos mp ON mp.photo_id = p.id
       LEFT JOIN meals m ON m.user_id = p.user_id AND m.deleted_at IS NULL AND (m.photo_id = p.id OR m.id = mp.meal_id)
       WHERE p.user_id = ? AND p.deleted_at IS NULL
       ORDER BY p.created_at DESC
       LIMIT 2000`,
    )
    .bind(userId)
    .all<KnownPhotoHash>();
  const byId = new Map(recent.results.map((photo) => [photo.id, photo]));
  // D1 allows 100 bound parameters per query; a full check-hashes batch is 100 hashes plus the user id.
  for (let start = 0; start < hashes.length; start += 90) {
    const chunk = hashes.slice(start, start + 90);
    const exact = await db
      .prepare(
        `SELECT p.id, p.content_sha256, p.perceptual_hash, p.status, p.captured_at, m.id AS meal_id
         FROM photos p
         LEFT JOIN meal_photos mp ON mp.photo_id = p.id
         LEFT JOIN meals m ON m.user_id = p.user_id AND m.deleted_at IS NULL AND (m.photo_id = p.id OR m.id = mp.meal_id)
         WHERE p.user_id = ? AND p.deleted_at IS NULL AND p.content_sha256 IN (${chunk.map(() => "?").join(", ")})`,
      )
      .bind(userId, ...chunk)
      .all<KnownPhotoHash>();
    for (const photo of exact.results) byId.set(photo.id, photo);
  }
  return [...byId.values()];
}

async function photoReference(db: D1Database, userId: string, photoId: string): Promise<PhotoReference> {
  const row = await ownedPhoto(db, userId, photoId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Photo not found");
  return {
    id: row.id,
    status: row.status,
    is_meal: row.is_meal === 1,
    google_media_item_id: row.google_media_item_id,
    google_status: row.google_status,
    content_sha256: row.content_sha256,
    duplicate_of_photo_id: row.duplicate_of_photo_id,
  };
}

async function ownedPhoto(db: D1Database, userId: string, photoId: string): Promise<PhotoRow | null> {
  return db
    .prepare(
      `SELECT id, content_sha256, status, is_meal, google_media_item_id, google_status, duplicate_of_photo_id, local_date, timezone
       FROM photos WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
    )
    .bind(photoId, userId)
    .first<PhotoRow>();
}

async function ownedDevice(db: D1Database, userId: string, deviceId: string | undefined): Promise<string | null> {
  if (!deviceId) return null;
  const row = await db.prepare("SELECT id FROM user_devices WHERE id = ? AND user_id = ?").bind(deviceId, userId).first<{ id: string }>();
  return row?.id ?? null;
}

async function insertPhoto(
  db: D1Database,
  input: {
    id: string;
    /** When set, update this existing row instead of inserting another copy of the same JPEG. */
    replaceId?: string | null;
    userId: string;
    deviceId: string | null;
    metadata: {
      content_sha256: string;
      perceptual_hash?: string | null;
      captured_at: string;
      local_date: string;
      timezone: string;
      source?: string;
      on_device_verdict?: string;
      on_device_labels?: { id: string; confidence: number }[];
    };
    status: PhotoStatus;
    isMeal: boolean;
    confidence: number | null;
    mediaItemId: string | null;
    albumId: string | null;
    googleStatus: GooglePhotoStatus;
    duplicateOf: string | null;
    stamp: string;
    analysis?: MealVision;
  },
): Promise<void> {
  const estimate = input.analysis ? JSON.stringify(publishedEstimate(input.analysis)) : null;
  const labels = input.metadata.on_device_labels ? JSON.stringify(input.metadata.on_device_labels) : null;
  try {
    if (input.replaceId) {
      const updated = await db
        .prepare(
          `UPDATE photos SET
             device_id = COALESCE(?, device_id),
             perceptual_hash = COALESCE(?, perceptual_hash),
             captured_at = ?,
             local_date = ?,
             timezone = ?,
             source = ?,
             status = ?,
             is_meal = ?,
             meal_confidence = ?,
             google_media_item_id = COALESCE(?, google_media_item_id),
             google_album_id = COALESCE(?, google_album_id),
             google_status = CASE WHEN ? = 'none' THEN google_status ELSE ? END,
             duplicate_of_photo_id = ?,
             ai_classification = ?,
             ai_estimate_json = ?,
             device_verdict = COALESCE(?, device_verdict),
             device_labels_json = COALESCE(?, device_labels_json),
             updated_at = ?,
             deleted_at = NULL
           WHERE id = ? AND user_id = ? AND content_sha256 = ? AND deleted_at IS NULL`,
        )
        .bind(
          input.deviceId,
          input.metadata.perceptual_hash ?? null,
          input.metadata.captured_at,
          input.metadata.local_date,
          input.metadata.timezone,
          input.metadata.source ?? "manual",
          input.status,
          input.isMeal ? 1 : 0,
          input.confidence,
          input.mediaItemId,
          input.albumId,
          input.googleStatus,
          input.googleStatus,
          input.duplicateOf,
          input.analysis?.classification ?? null,
          estimate,
          input.metadata.on_device_verdict ?? null,
          labels,
          input.stamp,
          input.replaceId,
          input.userId,
          input.metadata.content_sha256,
        )
        .run();
      if ((updated.meta.changes ?? 0) === 0) {
        const still = await db
          .prepare("SELECT id FROM photos WHERE id = ? AND user_id = ? AND content_sha256 = ? AND deleted_at IS NULL")
          .bind(input.replaceId, input.userId, input.metadata.content_sha256)
          .first<{ id: string }>();
        if (!still) throw new ApiError(409, "CONFLICT", "This photo is already saved and could not be analyzed again. Try again.");
      }
      return;
    }
    await db
      .prepare(
        `INSERT INTO photos (
           id, user_id, device_id, content_sha256, perceptual_hash, captured_at, local_date, timezone, source,
           status, is_meal, meal_confidence, google_media_item_id, google_album_id, google_status,
           duplicate_of_photo_id, ai_classification, ai_estimate_json, device_verdict, device_labels_json,
           created_at, updated_at, deleted_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .bind(
        input.id,
        input.userId,
        input.deviceId,
        input.metadata.content_sha256,
        input.metadata.perceptual_hash ?? null,
        input.metadata.captured_at,
        input.metadata.local_date,
        input.metadata.timezone,
        input.metadata.source ?? "manual",
        input.status,
        input.isMeal ? 1 : 0,
        input.confidence,
        input.mediaItemId,
        input.albumId,
        input.googleStatus,
        input.duplicateOf,
        input.analysis?.classification ?? null,
        estimate,
        input.metadata.on_device_verdict ?? null,
        labels,
        input.stamp,
        input.stamp,
      )
      .run();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw photoWriteError(error);
  }
}

function photoWriteError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  if (/unique constraint failed: photos\./i.test(message)) {
    return new ApiError(409, "CONFLICT", "This photo is already saved and could not be analyzed again. Try again.");
  }
  return error instanceof Error ? error : new Error(message);
}

/** Analyze Now on the same JPEG that was previously not a meal updates that row. */
function reopenedNonMealId(
  match: { status: string; photo_id: string | null },
  metadata: { content_sha256: string; force_meal?: boolean },
  known: readonly KnownPhotoHash[],
): string | null {
  if (metadata.force_meal !== true || !match.photo_id || !explicitPickReopens(match.status, true)) return null;
  if (match.status !== "non_meal") return null;
  const row = known.find((photo) => photo.id === match.photo_id && photo.content_sha256 === metadata.content_sha256);
  return row?.id ?? null;
}

/** A forced retry that still priced the food is logged, even if the model hedged with ignore. */
function withForcedMeal(analysis: MealVision, forceMeal: boolean): MealVision {
  if (!forceMeal || analysis.classification !== "ignore") return analysis;
  const priced = analysis.items.filter((item) => item.calories_kcal > 0);
  const first = priced[0];
  if (!first) return analysis;
  return {
    ...analysis,
    classification: "meal",
    is_meal: true,
    meal_name: analysis.meal_name || first.name || "Snack",
    suggested_meal_type: analysis.suggested_meal_type ?? "snack",
    items: priced,
  };
}

async function logAttempts(db: D1Database, userId: string, attempts: VisionAttempt[], photoId: string, now: Date): Promise<void> {
  for (const attempt of attempts) {
    await insertAi(db, {
      userId,
      model: attempt.model,
      fallbackUsed: attempt.fallbackUsed,
      promptTokens: attempt.promptTokens,
      completionTokens: attempt.completionTokens,
      estimatedCostUsd: attempt.estimatedCostUsd,
      latencyMs: attempt.latencyMs,
      status: attempt.status,
      relatedEntityId: photoId,
      now,
    });
  }
}

async function insertAi(
  db: D1Database,
  input: {
    userId: string;
    model: string;
    fallbackUsed: boolean;
    promptTokens: number | null;
    completionTokens: number | null;
    estimatedCostUsd: number | null;
    latencyMs: number;
    status: "ok" | "schema_error" | "upstream_error" | "rate_limited";
    relatedEntityId: string | null;
    now: Date;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO ai_requests (
         id, user_id, request_type, model, fallback_used, prompt_tokens, completion_tokens,
         estimated_cost_usd, latency_ms, status, related_entity_id, created_at
       ) VALUES (?, ?, 'meal_vision', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      uuidv7(input.now.getTime()),
      input.userId,
      input.model,
      input.fallbackUsed ? 1 : 0,
      input.promptTokens,
      input.completionTokens,
      input.estimatedCostUsd,
      input.latencyMs,
      input.status,
      input.relatedEntityId,
      nowIso(input.now),
    )
    .run();
}

interface MealLink {
  id: string;
  local_date: string;
  timezone: string;
  photo_id: string | null;
  is_user_edited: number;
}

async function mealForPhoto(db: D1Database, userId: string, photoId: string): Promise<MealLink | null> {
  return db
    .prepare(
      `SELECT m.id, m.local_date, m.timezone, m.photo_id, m.is_user_edited
       FROM meals m
       LEFT JOIN meal_photos mp ON mp.meal_id = m.id AND mp.photo_id = ?
       WHERE m.user_id = ? AND m.deleted_at IS NULL AND (m.photo_id = ? OR mp.photo_id IS NOT NULL)
       LIMIT 1`,
    )
    .bind(photoId, userId, photoId)
    .first<MealLink>();
}

async function linkMealPhoto(db: D1Database, mealId: string, photoId: string, sortOrder: number, stamp: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO meal_photos (meal_id, photo_id, sort_order, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(photo_id) DO NOTHING`,
    )
    .bind(mealId, photoId, sortOrder, stamp)
    .run();
}

export async function analyzeUploadedPhotos(
  db: D1Database,
  env: Env,
  deps: AppDeps,
  userId: string,
  files: { bytes: Uint8Array; type: string }[],
  metadataRaw: unknown,
): Promise<{ status: 200 | 201; body: AnalyzePhotoResponse }> {
  await requireConsent(db, userId);
  const parsed = AnalyzePhotoGroupSchema.safeParse(metadataRaw);
  if (!parsed.success) throw new ApiError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid photo");
  if (files.length !== parsed.data.photos.length) {
    throw new ApiError(400, "VALIDATION_ERROR", "images and metadata must match");
  }
  const incoming = [];
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index];
    const metadata = parsed.data.photos[index];
    if (!file || !metadata) throw new ApiError(400, "VALIDATION_ERROR", "images and metadata must match");
    if (file.bytes.byteLength > PHOTO_LIMITS.maxImageBytes) throw new ApiError(413, "PAYLOAD_TOO_LARGE", "Photo must be 2 MB or smaller");
    if (!isJpeg(file)) throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Photo must be a JPEG");
    if ((await sha256Hex(file.bytes)) !== metadata.content_sha256) throw new ApiError(400, "VALIDATION_ERROR", "Photo hash does not match");
    incoming.push({
      bytes: file.bytes,
      metadata,
      role: metadata.role === "context" ? ("context" as const) : ("new" as const),
      index,
      existingPhotoId: null as string | null,
      duplicateOf: null as string | null,
      duplicateMealId: null as string | null,
    });
  }

  const known = await loadKnown(db, userId, incoming.map((photo) => photo.metadata.content_sha256));
  for (const photo of incoming) {
    const match = matchHash(photo.metadata, known);
    if (photo.role === "context") {
      if (match.photo_id) photo.existingPhotoId = match.photo_id;
      else photo.role = "new";
      continue;
    }
    if (match.status === "excluded" && match.photo_id && explicitPickReopens(match.status, photo.metadata.force_meal === true)) {
      await unexcludePhoto(db, userId, match.photo_id, deps.now());
      continue;
    }
    const reopenedId = reopenedNonMealId(match, photo.metadata, known);
    if (reopenedId) {
      photo.existingPhotoId = reopenedId;
      continue;
    }
    if (match.status !== "new" && match.photo_id && !explicitPickReopens(match.status, photo.metadata.force_meal === true)) {
      photo.duplicateOf = match.photo_id;
      photo.duplicateMealId = match.meal_id;
    }
  }

  let fresh = incoming.filter((photo) => photo.role === "new" && !photo.duplicateOf);
  const deduped = dedupeMealFrames(
    fresh.map((photo) => ({
      id: String(photo.index),
      capturedAtMs: Date.parse(photo.metadata.captured_at),
      localDate: photo.metadata.local_date,
      assetId: null,
      contentSha256: photo.metadata.content_sha256,
      perceptualHash: photo.metadata.perceptual_hash ?? null,
    })),
  );
  const kept = new Set(deduped.kept.map((frame) => frame.id));
  const deferred = new Map<string, string>();
  for (const drop of deduped.dropped) {
    deferred.set(drop.frame.id, drop.matchedId);
  }
  fresh = fresh.filter((photo) => kept.has(String(photo.index)));
  if (fresh.length === 0) {
    const duplicate = incoming.find((photo) => photo.duplicateOf);
    if (!duplicate?.duplicateOf) throw new ApiError(400, "VALIDATION_ERROR", "No new meal photo");
    return duplicateResult(db, userId, duplicate.metadata, duplicate.duplicateOf, "duplicate", deps.now());
  }

  const context = incoming
    .filter((photo) => photo.role === "context" && photo.existingPhotoId)
    .sort((left, right) => Date.parse(left.metadata.captured_at) - Date.parse(right.metadata.captured_at));
  if (fresh.length === 1 && context.length === 0 && !parsed.data.candidate_meal_id) {
    const only = fresh[0];
    if (!only) throw new ApiError(400, "VALIDATION_ERROR", "No new meal photo");
    return analyzeUploadedPhoto(db, env, deps, userId, { bytes: only.bytes, type: "image/jpeg" }, only.metadata);
  }

  const now = deps.now();
  let candidate: MealLink | null = null;
  if (parsed.data.candidate_meal_id) {
    candidate = await db
      .prepare(
        `SELECT id, local_date, timezone, photo_id, is_user_edited
         FROM meals WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
      )
      .bind(parsed.data.candidate_meal_id, userId)
      .first<MealLink>();
  }
  if (!candidate && context[0]?.existingPhotoId) candidate = await mealForPhoto(db, userId, context[0].existingPhotoId);

  await enforceRateLimit(db, userId, now, visionLimits(env));
  const visionPhotos = [...context, ...fresh];
  const config = visionConfigFromEnv(env);
  const groupForce = visionPhotos.some((photo) => photo.metadata.force_meal === true);
  const loggedFoods = await loggedFoodsOnDates(
    db,
    userId,
    [...new Set(visionPhotos.map((photo) => photo.metadata.local_date))],
  );
  const hintPhoto = fresh[0] ?? visionPhotos[0];
  let grouped;
  try {
    grouped = await analyzeMealGroupVision(
      deps.fetch,
      config,
      visionPhotos.map((photo) => photo.bytes),
      {
        forceMeal: groupForce,
        capturedLocal: hintPhoto ? formatLocalCaptureLabel(hintPhoto.metadata.captured_at, hintPhoto.metadata.timezone) : null,
        otherMeals: loggedFoods.filter((meal) => meal.id !== candidate?.id).map((meal) => meal.name),
      },
    );
  } catch (error) {
    if (error instanceof VisionFailed) {
      await logAttempts(db, userId, error.attempts, fresh[0]?.metadata.client_photo_id ?? uuidv7(now.getTime()), now);
      throw error;
    }
    throw error;
  }
  await logAttempts(db, userId, grouped.attempts, fresh[0]?.metadata.client_photo_id ?? uuidv7(now.getTime()), now);

  const stamp = nowIso(now);
  const deviceCache = new Map<string, string | null>();
  const photoIdFor = new Map<number, string>();
  const mealIdFor = new Map<number, string | null>();
  const outcomeFor = new Map<number, "meal" | "attached" | "not_meal" | "duplicate">();
  const mealsTouched = new Set<string>();
  const dates = new Set<string>();
  const visionByIndex = new Map<number, MealVision>();
  let created = false;
  let reconnect = false;

  const assignPhotoId = (photo: (typeof fresh)[number]): string => {
    const existing = photoIdFor.get(photo.index);
    if (existing) return existing;
    const requested = photo.metadata.client_photo_id;
    const id = photo.existingPhotoId
      ?? (requested && /^[A-Za-z0-9_-]{8,80}$/.test(requested) ? requested : uuidv7(now.getTime() + photo.index + 1));
    photoIdFor.set(photo.index, id);
    return id;
  };

  const storePhoto = async (
    photo: (typeof fresh)[number],
    status: PhotoStatus,
    isMeal: boolean,
    analysis: MealVision | undefined,
    duplicateOf: string | null,
  ): Promise<void> => {
    const photoId = assignPhotoId(photo);
    let mediaItemId: string | null = null;
    let albumId: string | null = null;
    let googleStatus: GooglePhotoStatus = "none";
    if (isMeal && (await shouldUploadAlbum(db, userId, photo.metadata.upload_to_google_photos))) {
      try {
        const uploaded = await uploadMealPhoto(
          db,
          env,
          userId,
          deps.fetch,
          now,
          photo.bytes,
          `${analysis?.meal_name || "Meal"} (fitlogr estimate)`,
          `fitlogr-${photoId}.jpg`,
        );
        mediaItemId = uploaded.mediaItemId;
        albumId = uploaded.albumId;
        googleStatus = "uploaded";
      } catch (error) {
        if (error instanceof ApiError && error.code === "GOOGLE_QUOTA_EXCEEDED") googleStatus = "quota_exceeded";
        else if (error instanceof ApiError && error.code === GOOGLE_RECONNECT) {
          googleStatus = "failed";
          reconnect = true;
        } else if (error instanceof ApiError && error.code === "GOOGLE_UPSTREAM_ERROR") googleStatus = "failed";
        else throw error;
      }
    }
    const deviceKey = photo.metadata.device_id ?? "";
    if (!deviceCache.has(deviceKey)) deviceCache.set(deviceKey, await ownedDevice(db, userId, photo.metadata.device_id));
    await insertPhoto(db, {
      id: photoId,
      replaceId: photo.existingPhotoId,
      userId,
      deviceId: deviceCache.get(deviceKey) ?? null,
      metadata: photo.metadata,
      status,
      isMeal,
      confidence: analysis?.confidence ?? null,
      mediaItemId,
      albumId,
      googleStatus,
      duplicateOf,
      stamp,
      analysis,
    });
  };

  const attachFresh = async (photos: typeof fresh, mealId: string, analysis: MealVision, kind: "meal" | "attached"): Promise<void> => {
    const current = await db
      .prepare("SELECT COALESCE(MAX(sort_order), -1) AS n FROM meal_photos WHERE meal_id = ?")
      .bind(mealId)
      .first<{ n: number }>();
    let sort = (current?.n ?? -1) + 1;
    let linked = false;
    for (const photo of photos) {
      if (peopleDominantWithoutFood(photo.metadata.on_device_labels)) {
        await storePhoto(photo, "analyzed_non_meal", false, analysis, null);
        mealIdFor.set(photo.index, null);
        outcomeFor.set(photo.index, "not_meal");
        continue;
      }
      await storePhoto(photo, "analyzed_meal", true, analysis, null);
      await linkMealPhoto(db, mealId, assignPhotoId(photo), sort, stamp);
      sort += 1;
      mealIdFor.set(photo.index, mealId);
      outcomeFor.set(photo.index, kind);
      linked = true;
    }
    if (!linked) return;
    mealsTouched.add(mealId);
    const mealDate = photos.find((photo) => !peopleDominantWithoutFood(photo.metadata.on_device_labels))?.metadata.local_date;
    if (mealDate) dates.add(mealDate);
  };

  const slots = new Map(visionPhotos.map((photo, visionIndex) => [visionIndex, photo]));
  const groups = grouped.parsed.groups.slice();
  for (const index of grouped.parsed.unassigned) {
    const photo = slots.get(index);
    if (!photo || photo.role !== "new") continue;
    const single = await analyzeMealVision(deps.fetch, config, photo.bytes, {
      forceMeal: photo.metadata.force_meal === true,
      capturedLocal: formatLocalCaptureLabel(photo.metadata.captured_at, photo.metadata.timezone),
    });
    await logAttempts(db, userId, single.attempts, assignPhotoId(photo), now);
    groups.push({ photoIndexes: [index], vision: withForcedMeal(single.analysis, photo.metadata.force_meal === true) });
  }
  for (const group of groups) {
    const inGroup = group.photoIndexes.map((index) => slots.get(index)).filter((photo): photo is NonNullable<typeof photo> => Boolean(photo));
    const members = inGroup.filter((photo) => photo.role === "new" && !photo.duplicateOf);
    if (members.length === 0) continue;
    const edible = members.filter((photo) => !peopleDominantWithoutFood(photo.metadata.on_device_labels));
    // A nearby meal is only extended when this group also contains one of its photos. Time alone does not attach.
    const sharesLoggedMeal = Boolean(candidate) && inGroup.some((photo) => photo.role === "context" && photo.existingPhotoId);
    const force = edible.some((photo) => photo.metadata.force_meal === true);
    const clock = edible[0] ?? members[0];
    let vision = withForcedMeal(group.vision, force);
    if (clock) vision = withLocalMealType(vision, clock.metadata.captured_at, clock.metadata.timezone);
    group.vision = vision;
    for (const photo of members) visionByIndex.set(photo.index, vision);
    if (!isConfirmedMeal(vision, force)) {
      for (const photo of members) {
        await storePhoto(photo, "analyzed_non_meal", false, vision, null);
        mealIdFor.set(photo.index, null);
        outcomeFor.set(photo.index, "not_meal");
      }
      continue;
    }
    if (edible.length === 0) {
      await attachFresh(members, candidate?.id ?? "unlinked", vision, "attached");
      continue;
    }
    const guard = foodsFromOtherMeals(
      vision.items.map((item) => item.name),
      sharesLoggedMeal && candidate ? (loggedFoods.find((meal) => meal.id === candidate.id)?.itemNames ?? []) : [],
      loggedFoods.filter((meal) => meal.id !== candidate?.id),
    );
    const keptItems = vision.items.filter((_, index) => guard.keep[index] !== false);
    if (vision.items.length > 0 && keptItems.length === 0 && guard.attachMealId) {
      await attachFresh(members, guard.attachMealId, vision, "attached");
      continue;
    }
    if (keptItems.length > 0 && keptItems.length < vision.items.length) {
      vision = { ...vision, items: keptItems };
      group.vision = vision;
      for (const photo of members) visionByIndex.set(photo.index, vision);
    }
    const items = vision.items.length > 0 ? vision.items : [placeholderItem(vision)];
    if (candidate && sharesLoggedMeal) {
      const replaced = await replaceAiEstimate(db, userId, candidate.id, vision, items, stamp, now);
      if (!replaced) {
        await db.prepare("UPDATE meals SET updated_at = ? WHERE id = ? AND user_id = ?").bind(stamp, candidate.id, userId).run();
      }
      await attachFresh(members, candidate.id, vision, "attached");
      dates.add(candidate.local_date);
      continue;
    }
    const totals = totalsFromVisionItems(items);
      const primary = edible[0];
      if (!primary) continue;
      const mealId = uuidv7(now.getTime() + 30 + primary.index);
      const notes = [vision.notes, atwaterWarning(items)].filter((note): note is string => Boolean(note)).join(" ").slice(0, 500);
      await storePhoto(primary, "analyzed_meal", true, vision, null);
      await db
        .prepare(
          `INSERT INTO meals (
             id, user_id, photo_id, name, meal_type, eaten_at, local_date, timezone,
             calories_kcal, protein_g, carbs_g, fat_g, ai_confidence, ai_notes,
             is_ai_estimate, is_user_edited, user_edited_at, created_at, updated_at, deleted_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, NULL, ?, ?, NULL)`,
        )
        .bind(
          mealId,
          userId,
          assignPhotoId(primary),
          (vision.meal_name || "Meal").slice(0, 120),
          vision.suggested_meal_type ?? "meal",
          primary.metadata.captured_at,
          primary.metadata.local_date,
          primary.metadata.timezone,
          totals.calories_kcal,
          totals.protein_g,
          totals.carbs_g,
          totals.fat_g,
          vision.confidence,
          notes || null,
          stamp,
          stamp,
        )
        .run();
      let itemOffset = 0;
      for (const item of items) {
        await db
          .prepare(
            `INSERT INTO meal_items (
               id, meal_id, user_id, sort_order, name, quantity, unit, estimated_grams,
               calories_kcal, protein_g, carbs_g, fat_g, confidence, is_user_edited, created_at, updated_at, deleted_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, NULL)`,
          )
          .bind(
            uuidv7(now.getTime() + 40 + primary.index + itemOffset),
            mealId,
            userId,
            itemOffset,
            item.name,
            item.quantity,
            item.unit,
            item.estimated_grams,
            item.calories_kcal,
            item.protein_g,
            item.carbs_g,
            item.fat_g,
            item.confidence,
            stamp,
            stamp,
          )
          .run();
        itemOffset += 1;
      }
      await linkMealPhoto(db, mealId, assignPhotoId(primary), 0, stamp);
      mealIdFor.set(primary.index, mealId);
      outcomeFor.set(primary.index, "meal");
      const rest = members.filter((photo) => photo.index !== primary.index);
      if (rest.length > 0) await attachFresh(rest, mealId, vision, "meal");
      mealsTouched.add(mealId);
      dates.add(primary.metadata.local_date);
      created = true;
  }

  for (const [droppedId, keptId] of deferred) {
    const dropped = incoming.find((photo) => String(photo.index) === droppedId);
    const keptPhoto = incoming.find((photo) => String(photo.index) === keptId);
    if (!dropped || !keptPhoto) continue;
    const keptPhotoId = photoIdFor.get(keptPhoto.index) ?? null;
    if (dropped.metadata.content_sha256 === keptPhoto.metadata.content_sha256) {
      mealIdFor.set(dropped.index, mealIdFor.get(keptPhoto.index) ?? null);
      outcomeFor.set(dropped.index, "duplicate");
      continue;
    }
    if (!keptPhotoId) continue;
    const duplicateId = uuidv7(now.getTime() + 80 + dropped.index);
    const deviceKey = dropped.metadata.device_id ?? "";
    if (!deviceCache.has(deviceKey)) deviceCache.set(deviceKey, await ownedDevice(db, userId, dropped.metadata.device_id));
    await insertPhoto(db, {
      id: duplicateId,
      userId,
      deviceId: deviceCache.get(deviceKey) ?? null,
      metadata: dropped.metadata,
      status: "duplicate",
      isMeal: false,
      confidence: null,
      mediaItemId: null,
      albumId: null,
      googleStatus: "none",
      duplicateOf: keptPhotoId,
      stamp,
    });
    photoIdFor.set(dropped.index, duplicateId);
    mealIdFor.set(dropped.index, mealIdFor.get(keptPhoto.index) ?? null);
    outcomeFor.set(dropped.index, "duplicate");
  }

  for (const photo of incoming) {
    if (!photo.duplicateOf || photo.duplicateOf.startsWith("pending:")) continue;
    if (outcomeFor.has(photo.index)) continue;
    outcomeFor.set(photo.index, "duplicate");
    mealIdFor.set(photo.index, photo.duplicateMealId);
    photoIdFor.set(photo.index, photo.duplicateOf);
  }

  for (const date of dates) {
    const timezone = incoming.find((photo) => photo.metadata.local_date === date)?.metadata.timezone ?? candidate?.timezone ?? "UTC";
    await recomputeDailyIntake(db, userId, date, timezone, stamp);
  }

  const meals = [];
  for (const mealId of mealsTouched) meals.push(await getMeal(db, userId, mealId));
  const primaryFresh = fresh[0];
  const primaryPhotoId = primaryFresh ? photoIdFor.get(primaryFresh.index) : null;
  const primaryMealId = primaryFresh ? mealIdFor.get(primaryFresh.index) : null;
  const meal = primaryMealId ? meals.find((entry) => entry.id === primaryMealId) ?? (await getMeal(db, userId, primaryMealId)) : meals[0] ?? null;
  const photos = [];
  for (const id of new Set([...photoIdFor.values()].filter((id): id is string => Boolean(id)))) {
    photos.push(await photoReference(db, userId, id));
  }
  const photo = (primaryPhotoId ? photos.find((entry) => entry.id === primaryPhotoId) : null) ?? photos[0];
  if (!photo) throw new ApiError(500, "INTERNAL_ERROR", "Meal photo was not saved");
  const anyMeal = meals.length > 0;
  return {
    status: created ? 201 : 200,
    body: {
      outcome: anyMeal ? "meal" : "not_meal",
      classification: grouped.parsed.groups[0]?.vision.classification,
      estimate: grouped.parsed.groups[0] ? publishedEstimate(grouped.parsed.groups[0].vision) : undefined,
      photo,
      photos,
      meal: meal ?? null,
      meals,
      same_meal: grouped.parsed.sameMeal,
      groups: incoming.map((entry) => {
        const seen = visionByIndex.get(entry.index);
        return {
          photo_indexes: [entry.index],
          meal_id: mealIdFor.get(entry.index) ?? entry.duplicateMealId ?? (entry.role === "context" ? candidate?.id ?? null : null),
          outcome: outcomeFor.get(entry.index) ?? (entry.role === "context" ? "attached" : "not_meal"),
          ...(seen ? { estimate: publishedEstimate(seen) } : {}),
        };
      }),
      ...(reconnect ? { google_reconnect_required: true } : {}),
    },
  };
}

function withLocalMealType(analysis: MealVision, capturedAt: string, timeZone: string): MealVision {
  return {
    ...analysis,
    suggested_meal_type: mealTypeForCapture(capturedAt, timeZone, analysis.suggested_meal_type),
  };
}

async function loggedFoodsOnDates(db: D1Database, userId: string, dates: readonly string[]) {
  const byId = new Map<string, { id: string; name: string; itemNames: string[] }>();
  for (const date of dates) {
    if (!date) continue;
    const rows = await db
      .prepare(
        `SELECT m.id, m.name, i.name AS item_name
         FROM meals m
         LEFT JOIN meal_items i ON i.meal_id = m.id AND i.deleted_at IS NULL
         WHERE m.user_id = ? AND m.deleted_at IS NULL AND m.local_date = ?`,
      )
      .bind(userId, date)
      .all<{ id: string; name: string; item_name: string | null }>();
    for (const row of rows.results) {
      const meal = byId.get(row.id) ?? { id: row.id, name: row.name, itemNames: [] as string[] };
      if (row.item_name && !meal.itemNames.includes(row.item_name)) meal.itemNames.push(row.item_name);
      byId.set(row.id, meal);
    }
  }
  return [...byId.values()];
}

async function replaceAiEstimate(
  db: D1Database,
  userId: string,
  mealId: string,
  analysis: MealVision,
  items: MealVisionItem[],
  stamp: string,
  now: Date,
): Promise<boolean> {
  const totals = totalsFromVisionItems(items);
  const notes = [analysis.notes, atwaterWarning(items)].filter((note): note is string => Boolean(note)).join(" ").slice(0, 500);
  const result = await db
    .prepare(
      `UPDATE meals SET
         name = ?, meal_type = ?, calories_kcal = ?, protein_g = ?, carbs_g = ?, fat_g = ?,
         ai_confidence = ?, ai_notes = ?, is_ai_estimate = 1, updated_at = ?
       WHERE id = ? AND user_id = ? AND deleted_at IS NULL AND is_user_edited = 0`,
    )
    .bind(
      (analysis.meal_name || "Meal").slice(0, 120),
      analysis.suggested_meal_type ?? "meal",
      totals.calories_kcal,
      totals.protein_g,
      totals.carbs_g,
      totals.fat_g,
      analysis.confidence,
      notes || null,
      stamp,
      mealId,
      userId,
    )
    .run();
  if ((result.meta.changes ?? 0) === 0) return false;
  await db.prepare("DELETE FROM meal_items WHERE meal_id = ? AND user_id = ?").bind(mealId, userId).run();
  let offset = 0;
  for (const item of items) {
    await db
      .prepare(
        `INSERT INTO meal_items (
           id, meal_id, user_id, sort_order, name, quantity, unit, estimated_grams,
           calories_kcal, protein_g, carbs_g, fat_g, confidence, is_user_edited, created_at, updated_at, deleted_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, NULL)`,
      )
      .bind(
        uuidv7(now.getTime() + 50 + offset),
        mealId,
        userId,
        offset,
        item.name,
        item.quantity,
        item.unit,
        item.estimated_grams,
        item.calories_kcal,
        item.protein_g,
        item.carbs_g,
        item.fat_g,
        item.confidence,
        stamp,
        stamp,
      )
      .run();
    offset += 1;
  }
  return true;
}

function placeholderItem(analysis: MealVision): MealVisionItem {
  return {
    name: analysis.meal_name || "Meal",
    quantity: 1,
    unit: "serving",
    estimated_grams: null,
    calories_kcal: 0,
    protein_g: 0,
    carbs_g: 0,
    fat_g: 0,
    confidence: analysis.confidence,
  };
}

function isJpeg(file: { bytes: Uint8Array; type: string }): boolean {
  const type = file.type.toLowerCase();
  if (type && type !== "image/jpeg" && type !== "image/jpg") return false;
  return file.bytes.length > 3 && file.bytes[0] === 0xff && file.bytes[1] === 0xd8;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
