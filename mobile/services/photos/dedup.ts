import type { SQLiteDatabase } from "expo-sqlite";
import { PHOTO_LIMITS, hammingDistance } from "@fitlogr/shared";

interface LocalAssetMatch {
  local_asset_id: string;
  scan_status: string;
  perceptual_hash: string | null;
  captured_at: string | null;
  remote_photo_id: string | null;
  meal_id: string | null;
}

export interface LocalDuplicateMatch {
  kind: "duplicate" | "skipped" | "not_meal";
  message: string;
  mealId: string | null;
  remotePhotoId: string | null;
  reason: string;
  preserveExistingRow: boolean;
}

/**
 * Checks local SQLite for an existing match by assetId, SHA-256, perceptual dHash, or same-moment meal timestamp
 * so a photo already logged manually or by autoscan is never analyzed twice into two separate meals.
 */
export async function findLocalDuplicate(
  db: SQLiteDatabase,
  input: {
    assetId: string;
    sha256: string;
    dhash: string | null;
    capturedAt: string;
    localDate: string;
    forceMeal?: boolean;
  },
): Promise<LocalDuplicateMatch | null> {
  const forceMeal = input.forceMeal === true;
  const capturedMs = Date.parse(input.capturedAt);

  // 1. Exact assetId match
  const byAsset = await db.getFirstAsync<LocalAssetMatch>(
    `SELECT local_asset_id, scan_status, perceptual_hash, captured_at, remote_photo_id, meal_id
     FROM local_media_assets WHERE local_asset_id = ?`,
    input.assetId,
  );
  if (byAsset && !["pending", "error", "queued", "not_sent"].includes(byAsset.scan_status)) {
    if (byAsset.scan_status === "meal" || byAsset.meal_id) {
      return {
        kind: "duplicate",
        message: "That meal photo is already logged.",
        mealId: byAsset.meal_id,
        remotePhotoId: byAsset.remote_photo_id,
        reason: "same_asset_meal",
        preserveExistingRow: true,
      };
    }
    if (!forceMeal) {
      if (byAsset.scan_status === "duplicate" || byAsset.scan_status === "workout") {
        return {
          kind: "duplicate",
          message: "That photo is already logged.",
          mealId: byAsset.meal_id,
          remotePhotoId: byAsset.remote_photo_id,
          reason: `same_asset_${byAsset.scan_status}`,
          preserveExistingRow: true,
        };
      }
      if (byAsset.scan_status === "excluded") {
        return {
          kind: "skipped",
          message: "That photo was marked not a meal.",
          mealId: null,
          remotePhotoId: byAsset.remote_photo_id,
          reason: "same_asset_excluded",
          preserveExistingRow: true,
        };
      }
      if (byAsset.scan_status === "ignore" || byAsset.scan_status === "not_meal") {
        return {
          kind: "not_meal",
          message: "That photo was already checked and is not a meal.",
          mealId: null,
          remotePhotoId: byAsset.remote_photo_id,
          reason: "same_asset_non_meal",
          preserveExistingRow: true,
        };
      }
    }
  }

  // 2. Exact content SHA-256 match across local_media_assets
  const byHash = await db.getFirstAsync<LocalAssetMatch>(
    `SELECT local_asset_id, scan_status, perceptual_hash, captured_at, remote_photo_id, meal_id
     FROM local_media_assets
     WHERE content_sha256 = ? AND local_asset_id != ?
     ORDER BY CASE WHEN scan_status = 'meal' OR meal_id IS NOT NULL THEN 0 ELSE 1 END, updated_at DESC
     LIMIT 1`,
    input.sha256,
    input.assetId,
  );
  if (byHash) {
    if (byHash.scan_status === "meal" || byHash.meal_id || (!forceMeal && (byHash.scan_status === "duplicate" || byHash.scan_status === "workout"))) {
      return {
        kind: "duplicate",
        message: "That meal photo is already logged.",
        mealId: byHash.meal_id,
        remotePhotoId: byHash.remote_photo_id,
        reason: "same_sha256",
        preserveExistingRow: false,
      };
    }
    if (!forceMeal && byHash.scan_status === "excluded") {
      return {
        kind: "skipped",
        message: "That photo was marked not a meal.",
        mealId: null,
        remotePhotoId: byHash.remote_photo_id,
        reason: "same_sha256_excluded",
        preserveExistingRow: false,
      };
    }
  }

  // 3. Perceptual dHash or same-moment match against already-logged meals on the same local date
  if (Number.isFinite(capturedMs)) {
    const dayAssets = await db.getAllAsync<LocalAssetMatch>(
      `SELECT local_asset_id, scan_status, perceptual_hash, captured_at, remote_photo_id, meal_id
       FROM local_media_assets
       WHERE local_asset_id != ?
         AND (scan_status = 'meal' OR meal_id IS NOT NULL)
         AND (capture_date = ? OR captured_at IS NOT NULL)`,
      input.assetId,
      input.localDate,
    );
    for (const row of dayAssets) {
      const rowMs = row.captured_at ? Date.parse(row.captured_at) : Number.NaN;
      if (!Number.isFinite(rowMs)) continue;
      const gap = Math.abs(rowMs - capturedMs);
      if (gap > PHOTO_LIMITS.nearDuplicateWindowMs) continue;

      if (input.dhash && row.perceptual_hash) {
        const dist = hammingDistance(input.dhash, row.perceptual_hash);
        const similarBurst = gap <= PHOTO_LIMITS.sameMomentMs && dist <= PHOTO_LIMITS.burstHashDistance;
        if ((dist <= PHOTO_LIMITS.nearDuplicateDistance && (!forceMeal || gap <= PHOTO_LIMITS.sameMomentMs)) || similarBurst) {
          return {
            kind: "duplicate",
            message: "That meal photo is already logged.",
            mealId: row.meal_id,
            remotePhotoId: row.remote_photo_id,
            reason: similarBurst && dist > PHOTO_LIMITS.nearDuplicateDistance ? "burst" : `near_dhash_${dist}`,
            preserveExistingRow: false,
          };
        }
      } else if (Boolean(input.dhash) !== Boolean(row.perceptual_hash) && gap <= PHOTO_LIMITS.sameMomentMs) {
        return {
          kind: "duplicate",
          message: "That meal photo is already logged.",
          mealId: row.meal_id,
          remotePhotoId: row.remote_photo_id,
          reason: "same_moment_asset",
          preserveExistingRow: false,
        };
      }
    }

    // 4. Same-moment match against existing meals in `meals` (catches manual picks synced from server or picked under a temp URI)
    const dayMeals = await db.getAllAsync<{ id: string; eaten_at: string; photo_id: string | null }>(
      `SELECT id, eaten_at, photo_id FROM meals WHERE substr(local_date, 1, 10) = ?`,
      input.localDate,
    );
    for (const meal of dayMeals) {
      const mealMs = Date.parse(meal.eaten_at);
      if (!Number.isFinite(mealMs)) continue;
      if (!input.dhash && Math.abs(mealMs - capturedMs) <= PHOTO_LIMITS.sameMomentMs) {
        return {
          kind: "duplicate",
          message: "That meal photo is already logged.",
          mealId: meal.id,
          remotePhotoId: meal.photo_id,
          reason: "same_moment_meal",
          preserveExistingRow: false,
        };
      }
    }
  }

  return null;
}
