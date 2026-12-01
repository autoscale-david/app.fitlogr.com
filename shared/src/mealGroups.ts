import { PHOTO_LIMITS, hammingDistance } from "./photos";

/** Distinct photos taken this close together on one local date can be one meal. */
export const SAME_MEAL_WINDOW_MS = PHOTO_LIMITS.sameMealWindowMs;

export interface MealPhotoStamp {
  id: string;
  capturedAtMs: number;
  localDate: string;
  assetId?: string | null;
  contentSha256?: string | null;
  perceptualHash?: string | null;
  mealId?: string | null;
}

export interface DroppedMealFrame<T extends MealPhotoStamp> {
  frame: T;
  matchedId: string;
  reason: "same_asset" | "same_sha256" | "near_dhash" | "burst";
}

/**
 * Drops exact and near-identical frames before a meal estimate.
 * Different angles stay: a dHash only matches within the existing near-duplicate distance,
 * and a burst match is only the 2 second window already used for duplicate suppression.
 * The earliest frame is the one that is kept.
 */
export function dedupeMealFrames<T extends MealPhotoStamp>(frames: readonly T[]): {
  kept: T[];
  dropped: DroppedMealFrame<T>[];
} {
  const sorted = [...frames].sort(byCapture);
  const kept: T[] = [];
  const dropped: DroppedMealFrame<T>[] = [];
  for (const frame of sorted) {
    let match: { id: string; reason: DroppedMealFrame<T>["reason"] } | null = null;
    for (const prior of kept) {
      const reason = frameDuplicateReason(prior, frame);
      if (reason) {
        match = { id: prior.id, reason };
        break;
      }
    }
    if (match) dropped.push({ frame, matchedId: match.id, reason: match.reason });
    else kept.push(frame);
  }
  return { kept, dropped };
}

/**
 * Photos to send in one vision call. This is not a decision that they are one meal.
 * Photos on different local dates never share a call, even when the clock gap is under an hour.
 * Within a date, a photo joins the open set when it is within an hour of the previous photo,
 * so 12:00, 12:50, and 1:40 are one candidate set. The model then keeps related foods together
 * and saves unrelated foods as separate meals.
 */
export function clusterMealPhotos<T extends MealPhotoStamp>(frames: readonly T[]): T[][] {
  const byDate = new Map<string, T[]>();
  for (const frame of frames) {
    const list = byDate.get(frame.localDate) ?? [];
    list.push(frame);
    byDate.set(frame.localDate, list);
  }
  const clusters: T[][] = [];
  for (const group of byDate.values()) {
    const sorted = [...group].sort(byCapture);
    let current: T[] = [];
    for (const frame of sorted) {
      const previous = current[current.length - 1];
      if (!previous || frame.capturedAtMs - previous.capturedAtMs <= SAME_MEAL_WINDOW_MS) current.push(frame);
      else {
        clusters.push(current);
        current = [frame];
      }
    }
    if (current.length > 0) clusters.push(current);
  }
  return clusters;
}

/** Splits a time-ordered cluster so one vision request stays within `max` photos. */
export function chunkMealCluster<T>(cluster: readonly T[], max: number = PHOTO_LIMITS.maxMealPhotos): T[][] {
  if (cluster.length === 0) return [];
  const size = Math.max(1, max);
  const chunks: T[][] = [];
  for (let index = 0; index < cluster.length; index += size) chunks.push(cluster.slice(index, index + size));
  return chunks;
}

/**
 * The logged meal whose photos are within an hour of any fresh photo, on the same local date.
 * The closest photo wins. Ties break by meal id so the choice is stable.
 */
export function nearestLoggedMeal<T extends MealPhotoStamp>(
  fresh: readonly T[],
  logged: readonly T[],
): { mealId: string; photos: T[] } | null {
  const photosByMeal = new Map<string, T[]>();
  let best: { mealId: string; gap: number } | null = null;
  for (const photo of logged) {
    if (!photo.mealId) continue;
    const list = photosByMeal.get(photo.mealId) ?? [];
    list.push(photo);
    photosByMeal.set(photo.mealId, list);
    for (const candidate of fresh) {
      if (candidate.localDate !== photo.localDate) continue;
      const gap = Math.abs(candidate.capturedAtMs - photo.capturedAtMs);
      if (gap > SAME_MEAL_WINDOW_MS) continue;
      if (!best || gap < best.gap || (gap === best.gap && photo.mealId < best.mealId)) {
        best = { mealId: photo.mealId, gap };
      }
    }
  }
  if (!best) return null;
  return { mealId: best.mealId, photos: photosByMeal.get(best.mealId) ?? [] };
}

/** Shown after Analyze Now attaches a photo to a meal that is already on the log. */
export function mergedMealMessage(mealName: string): string {
  return `Merged with ${mealName}.`;
}

/** Primary id first. An older meal that only has `photo_id` still displays that one photo. */
export function mealPhotoIds(input: {
  photo_id?: string | null;
  photo_ids?: readonly string[] | null;
  photoId?: string | null;
  photoIds?: readonly string[] | null;
}): string[] {
  const listed = [...(input.photoIds ?? input.photo_ids ?? [])].filter((id) => id.length > 0);
  if (listed.length > 0) return listed;
  const primary = input.photoId ?? input.photo_id;
  return primary ? [primary] : [];
}

function byCapture(left: MealPhotoStamp, right: MealPhotoStamp): number {
  return left.capturedAtMs - right.capturedAtMs || left.id.localeCompare(right.id);
}

function frameDuplicateReason(left: MealPhotoStamp, right: MealPhotoStamp): DroppedMealFrame<MealPhotoStamp>["reason"] | null {
  if (left.assetId && right.assetId && left.assetId === right.assetId) return "same_asset";
  if (left.contentSha256 && right.contentSha256 && left.contentSha256 === right.contentSha256) return "same_sha256";
  const gap = Math.abs(left.capturedAtMs - right.capturedAtMs);
  if (left.perceptualHash && right.perceptualHash && gap <= PHOTO_LIMITS.nearDuplicateWindowMs) {
    if (hammingDistance(left.perceptualHash, right.perceptualHash) <= PHOTO_LIMITS.nearDuplicateDistance) return "near_dhash";
  }
  if (Number.isFinite(gap) && gap <= PHOTO_LIMITS.sameMomentMs) return "burst";
  return null;
}
