import type { PhotoErrorReportRequest } from "@fitlogr/shared";
import { ApiError } from "../http";
import { nowIso } from "../ids";

export interface SavedPhotoErrorReport {
  id: string;
  created: boolean;
}

/** Inserts a phone-authored report, or updates it when the same account retries the same id. */
export async function savePhotoErrorReport(
  db: D1Database,
  userId: string,
  body: PhotoErrorReportRequest,
  now: Date,
): Promise<SavedPhotoErrorReport> {
  const existing = await db
    .prepare("SELECT user_id FROM photo_error_reports WHERE id = ?")
    .bind(body.id)
    .first<{ user_id: string }>();
  if (existing && existing.user_id !== userId) {
    throw new ApiError(409, "CONFLICT", "That report belongs to another account");
  }
  const createdAt = body.created_at ?? nowIso(now);
  const updatedAt = nowIso(now);
  const label = (body.expected_label ?? "").trim().slice(0, 120);
  const photoId = body.photo_id ?? null;
  const calories = body.expected_calories_kcal ?? null;
  const protein = body.expected_protein_g ?? null;
  const carbs = body.expected_carbs_g ?? null;
  const fat = body.expected_fat_g ?? null;
  if (existing) {
    await db
      .prepare(
        `UPDATE photo_error_reports
         SET local_asset_id = ?, photo_id = ?, capture_date = ?, expected_category = ?, expected_label = ?,
             expected_calories_kcal = ?, expected_protein_g = ?, expected_carbs_g = ?, expected_fat_g = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`,
      )
      .bind(
        body.local_asset_id,
        photoId,
        body.capture_date,
        body.expected_category,
        label,
        calories,
        protein,
        carbs,
        fat,
        updatedAt,
        body.id,
        userId,
      )
      .run();
    return { id: body.id, created: false };
  }
  await db
    .prepare(
      `INSERT INTO photo_error_reports (
         id, user_id, local_asset_id, photo_id, capture_date, expected_category, expected_label,
         expected_calories_kcal, expected_protein_g, expected_carbs_g, expected_fat_g, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      body.id,
      userId,
      body.local_asset_id,
      photoId,
      body.capture_date,
      body.expected_category,
      label,
      calories,
      protein,
      carbs,
      fat,
      createdAt,
      updatedAt,
    )
    .run();
  return { id: body.id, created: true };
}
