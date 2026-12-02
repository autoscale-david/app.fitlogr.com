import type { SQLiteDatabase } from "expo-sqlite";
import { nearestLoggedMeal, type MealPhotoStamp } from "@fitlogr/shared";

export interface LoggedMealPhoto {
  assetId: string;
  mealId: string;
  uri: string | null;
  sha256: string | null;
  dhash: string | null;
  capturedAt: string | null;
  localDate: string | null;
  remotePhotoId: string | null;
  thumbUri: string | null;
}

/**
 * Photo-backed meal already on this phone within an hour of the new photos, on the same local date.
 * Exact duplicates are handled before this, so a match here is a different frame of a possible same meal.
 */
export async function findLoggedMealContext(
  db: SQLiteDatabase,
  input: { capturedAtMs: number; localDate: string; excludeAssetIds?: readonly string[]; perceptualHash?: string | null }[],
): Promise<{ mealId: string; photos: LoggedMealPhoto[] } | null> {
  if (input.length === 0) return null;
  const dates = [...new Set(input.map((photo) => photo.localDate))];
  const exclude = new Set(input.flatMap((photo) => photo.excludeAssetIds ?? []));
  const rows: LoggedMealPhoto[] = [];
  for (const date of dates) {
    const found = await db.getAllAsync<
      LoggedMealPhoto & {
        local_asset_id: string;
        meal_id: string;
        content_sha256: string | null;
        perceptual_hash: string | null;
        captured_at: string | null;
        capture_date: string | null;
        remote_photo_id: string | null;
        thumb_uri: string | null;
      }
    >(
      `SELECT local_asset_id, meal_id, uri, content_sha256, perceptual_hash, captured_at, capture_date, remote_photo_id, thumb_uri
       FROM local_media_assets
       WHERE meal_id IS NOT NULL AND scan_status = 'meal' AND capture_date = ?`,
      date,
    );
    for (const row of found) {
      if (exclude.has(row.local_asset_id)) continue;
      rows.push({
        assetId: row.local_asset_id,
        mealId: row.meal_id,
        uri: row.uri,
        sha256: row.content_sha256,
        dhash: row.perceptual_hash,
        capturedAt: row.captured_at,
        localDate: row.capture_date,
        remotePhotoId: row.remote_photo_id,
        thumbUri: row.thumb_uri,
      });
    }
  }
  const logged: MealPhotoStamp[] = rows.flatMap((photo) => {
    const capturedAtMs = photo.capturedAt ? Date.parse(photo.capturedAt) : Number.NaN;
    if (!photo.localDate || !Number.isFinite(capturedAtMs)) return [];
    return [{ id: photo.assetId, capturedAtMs, localDate: photo.localDate, mealId: photo.mealId, contentSha256: photo.sha256, perceptualHash: photo.dhash }];
  });
  const fresh: MealPhotoStamp[] = input.map((photo, index) => ({
    id: `fresh-${index}`,
    capturedAtMs: photo.capturedAtMs,
    localDate: photo.localDate,
    perceptualHash: photo.perceptualHash ?? null,
  }));
  const nearest = nearestLoggedMeal(fresh, logged);
  if (!nearest) return null;
  const photos = rows.filter((photo) => photo.mealId === nearest.mealId);
  return { mealId: nearest.mealId, photos };
}
