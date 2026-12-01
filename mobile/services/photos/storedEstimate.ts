import type { AnalyzePhotoResponse, Meal, PhotoEstimate } from "@fitlogr/shared";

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

/** This photo's vision estimate. A multi-photo response does not borrow another photo's reason. */
export function photoVisionEstimate(analyzed: AnalyzePhotoResponse, photoIndex: number): PhotoEstimate | undefined {
  const group = analyzed.groups?.find((entry) => entry.photo_indexes.includes(photoIndex));
  if (group?.estimate) return group.estimate;
  if ((analyzed.groups?.length ?? 0) > 1) return undefined;
  return analyzed.estimate;
}

/**
 * Keeps each photo's own calories and reason.
 * The saved meal total is used only for a single-photo response, where that meal is this photo.
 */
export function buildStoredEstimate(
  analyzed: AnalyzePhotoResponse,
  meal: Meal | null | undefined = analyzed.meal,
  photoIndex?: number,
): StoredPhotoEstimate | null {
  const perPhoto = photoIndex !== undefined && (analyzed.groups?.length ?? 0) > 0;
  const own = perPhoto ? photoVisionEstimate(analyzed, photoIndex) : analyzed.estimate;
  if (perPhoto) {
    if (!own) return null;
    return {
      name: meal?.name,
      kcal: own.kcal,
      items: own.items,
      reason: own.reason,
      confidence: own.confidence,
    };
  }
  if (!meal && !own) return null;
  const mealItems = meal?.items?.filter((item) => !item.deleted_at).map((item) => ({ name: item.name, kcal: item.calories_kcal }));
  return {
    name: meal?.name,
    kcal: meal?.calories_kcal ?? own?.kcal,
    protein_g: meal?.protein_g,
    carbs_g: meal?.carbs_g,
    fat_g: meal?.fat_g,
    items: mealItems && mealItems.length > 0 ? mealItems : own?.items,
    reason: own?.reason,
    confidence: own?.confidence,
  };
}

/** A later duplicate write must not downgrade a photo that already logged a meal. */
export function mergedScanStatus(current: string | null | undefined, incoming: string): string {
  if (current === "meal" && incoming === "duplicate") return "meal";
  return incoming;
}

export const SCAN_STATUS_ON_CONFLICT = `CASE
  WHEN local_media_assets.scan_status = 'meal' AND excluded.scan_status = 'duplicate' THEN 'meal'
  ELSE excluded.scan_status
END`;
