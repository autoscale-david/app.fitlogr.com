import type { ResetDayRequest } from "@fitlogr/shared";
import { recomputeHealthDates } from "../health/aggregate";
import { recomputeDailyIntake } from "../db/summaries";
import { nowIso } from "../ids";

export interface ResetDayResult {
  local_date: string;
  meals: number;
  photos: number;
  workouts: number;
}

/**
 * Hard-deletes one local calendar day so content hashes cannot block a rescan
 * and sync cannot restore the meals that were just cleared.
 */
export async function resetLocalDay(db: D1Database, userId: string, input: ResetDayRequest, now: Date): Promise<ResetDayResult> {
  const date = input.local_date;
  const stamp = nowIso(now);
  const mealRows = await db
    .prepare("SELECT id, timezone FROM meals WHERE user_id = ? AND local_date = ?")
    .bind(userId, date)
    .all<{ id: string; timezone: string }>();
  const photoRows = await db
    .prepare(
      `SELECT id, timezone FROM photos WHERE user_id = ? AND local_date = ?
       UNION
       SELECT p.id, p.timezone FROM photos p
       JOIN meals m ON m.photo_id = p.id
       WHERE m.user_id = ? AND m.local_date = ?
       UNION
       SELECT p.id, p.timezone FROM photos p
       JOIN meal_photos mp ON mp.photo_id = p.id
       JOIN meals m ON m.id = mp.meal_id
       WHERE m.user_id = ? AND m.local_date = ?`,
    )
    .bind(userId, date, userId, date, userId, date)
    .all<{ id: string; timezone: string }>();
  const mealIds = [...new Set(mealRows.results.map((row) => row.id))];
  const photoIds = [...new Set(photoRows.results.map((row) => row.id))];
  const timezone = mealRows.results[0]?.timezone ?? photoRows.results[0]?.timezone ?? "UTC";

  if (photoIds.length > 0) {
    const marks = placeholders(photoIds.length);
    await db
      .prepare(`UPDATE meals SET photo_id = NULL WHERE user_id = ? AND photo_id IN (${marks})`)
      .bind(userId, ...photoIds)
      .run();
    await db
      .prepare(`UPDATE photos SET duplicate_of_photo_id = NULL WHERE user_id = ? AND duplicate_of_photo_id IN (${marks})`)
      .bind(userId, ...photoIds)
      .run();
    await db.prepare(`DELETE FROM photo_exclusions WHERE user_id = ? AND photo_id IN (${marks})`).bind(userId, ...photoIds).run();
  }
  if (mealIds.length > 0) {
    await db.prepare(`DELETE FROM meals WHERE user_id = ? AND id IN (${placeholders(mealIds.length)})`).bind(userId, ...mealIds).run();
  }
  if (photoIds.length > 0) {
    await db.prepare(`DELETE FROM photos WHERE user_id = ? AND id IN (${placeholders(photoIds.length)})`).bind(userId, ...photoIds).run();
  }
  const workouts = await db
    .prepare("DELETE FROM health_records WHERE user_id = ? AND local_date = ? AND record_type = 'workout'")
    .bind(userId, date)
    .run();
  await recomputeDailyIntake(db, userId, date, timezone, stamp);
  await recomputeHealthDates(db, userId, [date], stamp);
  return {
    local_date: date,
    meals: mealIds.length,
    photos: photoIds.length,
    workouts: workouts.meta.changes ?? 0,
  };
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}
