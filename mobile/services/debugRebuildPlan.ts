import type { SQLiteDatabase } from "expo-sqlite";
import { addDays, localDateISO, parseLocalDate } from "./dates";

export type RebuildPhase = "resetting" | "rescanning" | "done";

export interface RebuildResult {
  server: { meals: number; photos: number; workouts: number };
  scan: { meals: number; analysed: number };
  health: { records: number; workouts: number };
}

export interface RebuildDeps {
  resetServer(localDate: string): Promise<{ meals: number; photos: number; workouts: number }>;
  clearLocal(localDate: string): Promise<void>;
  scanDay(localDate: string): Promise<{ meals: number; analysed: number }>;
  reimportHealth(localDate: string): Promise<{ records: number; workouts: number }>;
  sync(): Promise<void>;
}

const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;
const RESUME_AT_KEY = "photo_resume_at";

export async function resetAndRebuildDay(
  localDate: string,
  deps: RebuildDeps,
  onPhase?: (phase: RebuildPhase) => void,
): Promise<RebuildResult> {
  if (!LOCAL_DATE.test(localDate)) throw new Error("Choose a day to reset.");
  onPhase?.("resetting");
  const server = await deps.resetServer(localDate);
  await deps.clearLocal(localDate);
  onPhase?.("rescanning");
  const scan = await deps.scanDay(localDate);
  const health = await deps.reimportHealth(localDate);
  await deps.sync();
  onPhase?.("done");
  return { server, scan, health };
}

export function rebuildSummary(result: RebuildResult): string {
  return `Reset ${result.server.meals} meals and ${result.server.workouts} workouts, then scanned photos (${result.scan.meals} meals) and Apple Health (${result.health.workouts} workouts).`;
}

/** How many history days to request so `localDate` is inside the window. Today is 1. */
export function localDaysBack(localDate: string, today = localDateISO()): number {
  const days = Math.round((parseLocalDate(today).getTime() - parseLocalDate(localDate).getTime()) / 86_400_000);
  return Math.min(365, Math.max(1, days + 1));
}

export function healthRecordsForLocalDate<T extends { local_date: string }>(records: readonly T[], localDate: string): T[] {
  return records.filter((record) => record.local_date === localDate);
}

export async function clearLocalDay(db: SQLiteDatabase, localDate: string): Promise<void> {
  const start = parseLocalDate(localDate).toISOString();
  const end = parseLocalDate(addDays(localDate, 1)).toISOString();
  await db.runAsync(
    `DELETE FROM sync_outbox WHERE entity_type = 'meal' AND entity_id IN (
       SELECT id FROM meals WHERE substr(local_date, 1, 10) = ?
     )`,
    localDate,
  );
  await db.runAsync(
    `DELETE FROM local_media_assets
     WHERE substr(COALESCE(capture_date, ''), 1, 10) = ?
        OR meal_id IN (SELECT id FROM meals WHERE substr(local_date, 1, 10) = ?)`,
    localDate,
    localDate,
  );
  await db.runAsync(
    `DELETE FROM meal_items WHERE meal_id IN (SELECT id FROM meals WHERE substr(local_date, 1, 10) = ?)`,
    localDate,
  );
  await db.runAsync(`DELETE FROM meals WHERE substr(local_date, 1, 10) = ?`, localDate);
  await db.runAsync(`DELETE FROM workouts WHERE substr(local_date, 1, 10) = ?`, localDate);
  await db.runAsync(`DELETE FROM photo_error_reports WHERE substr(capture_date, 1, 10) = ?`, localDate);
  await db.runAsync(`DELETE FROM debug_log WHERE at >= ? AND at < ?`, start, end);
  await db.runAsync(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    RESUME_AT_KEY,
    "",
  );
}
