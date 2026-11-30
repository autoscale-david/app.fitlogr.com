import type { SQLiteDatabase } from "expo-sqlite";
import { addDays, localDateISO } from "../dates";

export interface HistoryWindowCounts {
  photos: number;
  healthRecords: number;
  meals: number;
}

export interface DayPhotoSummary {
  checked: number;
  lookLikeFood: number;
  analyzed: number;
  waiting: number;
  logged: number;
}

export interface AuditDay {
  date: string;
  photos: number;
  food: number;
  meals: number;
  workouts: number;
  steps: number | null;
  activeKcal: number | null;
}

export type AuditFilter = "all" | "sent" | "meals" | "kept";

export interface AuditEntry {
  id: string;
  capturedAt: string | null;
  captureDate: string;
  photoSource: string | null;
  uri: string | null;
  verdict: string | null;
  labels: { id: string; confidence: number }[];
  aiState: string;
  classification: string | null;
  confidence: number | null;
  estimate: {
    name?: string;
    kcal?: number;
    kind?: string;
    items?: { name: string; kcal: number }[];
    reason?: string;
    protein_g?: number;
    carbs_g?: number;
    fat_g?: number;
  } | null;
  remotePhotoId: string | null;
  mealId: string | null;
  thumbUri: string | null;
  error: string | null;
  classifiedAt: string | null;
  aiAt: string | null;
}

export interface DayMeal {
  id: string;
  name: string;
  kcal: number;
  eatenAt: string;
}

export interface DayWorkout {
  id: string;
  name: string;
  kcal: number;
  minutes: number;
  startTime: string;
}

export interface DayHealth {
  steps: number | null;
  activeKcal: number | null;
  restingKcal: number | null;
  avgHr: number | null;
  weightKg: number | null;
  workouts: DayWorkout[];
  meals: DayMeal[];
}

export async function listAuditDays(db: SQLiteDatabase): Promise<AuditDay[]> {
  const photos = await db.getAllAsync<{ date: string; photos: number; food: number; photoMeals: number; photoWorkouts: number }>(
    `SELECT capture_date AS date,
            COUNT(*) AS photos,
            SUM(CASE WHEN verdict IN ('food', 'workout', 'uncertain') THEN 1 ELSE 0 END) AS food,
            SUM(CASE WHEN scan_status = 'meal' THEN 1 ELSE 0 END) AS photoMeals,
            SUM(CASE WHEN scan_status = 'workout' OR ai_classification = 'workout' THEN 1 ELSE 0 END) AS photoWorkouts
     FROM local_media_assets
     WHERE capture_date IS NOT NULL AND capture_date != ''
     GROUP BY capture_date`,
  );
  const meals = await db.getAllAsync<{ date: string; n: number }>(
    `SELECT substr(local_date, 1, 10) AS date, COUNT(*) AS n FROM meals GROUP BY substr(local_date, 1, 10)`,
  );
  const activity = await db.getAllAsync<{ local_date: string; steps: number | null; active_kcal: number | null }>(
    `SELECT local_date, steps, active_kcal FROM daily_activity`,
  );
  const workoutDays = await db.getAllAsync<{ date: string; n: number }>(
    `SELECT substr(local_date, 1, 10) AS date, COUNT(*) AS n FROM workouts GROUP BY substr(local_date, 1, 10)`,
  );
  const byDate = new Map<string, AuditDay>();
  const ensure = (date: string) => {
    const existing = byDate.get(date);
    if (existing) return existing;
    const created: AuditDay = { date, photos: 0, food: 0, meals: 0, workouts: 0, steps: null, activeKcal: null };
    byDate.set(date, created);
    return created;
  };
  for (const row of photos) {
    const day = ensure(row.date);
    day.photos = Number(row.photos) || 0;
    day.food = Number(row.food) || 0;
    day.workouts = Number(row.photoWorkouts) || 0;
  }
  for (const row of meals) {
    if (!row.date) continue;
    ensure(row.date).meals = Number(row.n) || 0;
  }
  for (const row of workoutDays) {
    if (!row.date) continue;
    const day = ensure(row.date);
    day.workouts = Math.max(day.workouts, Number(row.n) || 0);
  }
  for (const row of activity) {
    const day = ensure(row.local_date);
    day.steps = row.steps;
    day.activeKcal = row.active_kcal;
  }
  return [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date));
}

export async function dayHealth(db: SQLiteDatabase, date: string): Promise<DayHealth> {
  const activity = await db.getFirstAsync<{
    steps: number | null;
    active_kcal: number | null;
    resting_kcal: number | null;
    avg_hr: number | null;
  }>(`SELECT steps, active_kcal, resting_kcal, avg_hr FROM daily_activity WHERE local_date = ?`, date);
  const weight = await db.getFirstAsync<{ weight_kg: number }>(`SELECT weight_kg FROM weights WHERE local_date = ?`, date);
  const workouts = await db.getAllAsync<{ id: string; name: string; calories_kcal: number; duration_min: number; start_time: string }>(
    `SELECT id, name, calories_kcal, duration_min, start_time FROM workouts WHERE substr(local_date, 1, 10) = ? ORDER BY start_time`,
    date,
  );
  const meals = await db.getAllAsync<{ id: string; name: string; calories_kcal: number; eaten_at: string }>(
    `SELECT id, name, calories_kcal, eaten_at FROM meals WHERE substr(local_date, 1, 10) = ? ORDER BY eaten_at`,
    date,
  );
  return {
    steps: activity?.steps ?? null,
    activeKcal: activity?.active_kcal ?? null,
    restingKcal: activity?.resting_kcal ?? null,
    avgHr: activity?.avg_hr ?? null,
    weightKg: weight?.weight_kg ?? null,
    workouts: workouts.map((row) => ({
      id: row.id,
      name: row.name,
      kcal: row.calories_kcal,
      minutes: row.duration_min,
      startTime: row.start_time,
    })),
    meals: meals.map((row) => ({ id: row.id, name: row.name, kcal: row.calories_kcal, eatenAt: row.eaten_at })),
  };
}

export async function listAuditEntries(db: SQLiteDatabase, date: string, filter: AuditFilter): Promise<AuditEntry[]> {
  const where =
    filter === "meals"
      ? "AND a.scan_status = 'meal'"
      : filter === "sent"
        ? "AND a.scan_status NOT IN ('not_sent', 'screenshot') AND IFNULL(a.verdict, '') NOT IN ('screenshot', 'unreadable', 'not_relevant')"
        : filter === "kept"
          ? "AND (a.scan_status = 'not_sent' OR a.verdict IN ('not_relevant', 'screenshot', 'unreadable'))"
          : "";
  const rows = await db.getAllAsync<{
    local_asset_id: string;
    captured_at: string | null;
    capture_date: string;
    photo_source: string | null;
    uri: string | null;
    verdict: string | null;
    labels_json: string | null;
    scan_status: string;
    ai_classification: string | null;
    ai_confidence: number | null;
    ai_estimate_json: string | null;
    remote_photo_id: string | null;
    meal_id: string | null;
    thumb_uri: string | null;
    last_error: string | null;
    classified_at: string | null;
    ai_at: string | null;
    meal_name: string | null;
    meal_kcal: number | null;
    meal_protein_g: number | null;
    meal_carbs_g: number | null;
    meal_fat_g: number | null;
  }>(
    `SELECT a.local_asset_id, a.captured_at, a.capture_date, a.photo_source, a.uri, a.verdict, a.labels_json, a.scan_status,
            a.ai_classification, a.ai_confidence, a.ai_estimate_json, a.remote_photo_id, a.meal_id,
            a.thumb_uri, a.last_error, a.classified_at, a.ai_at,
            m.name AS meal_name, m.calories_kcal AS meal_kcal, m.protein_g AS meal_protein_g,
            m.carbs_g AS meal_carbs_g, m.fat_g AS meal_fat_g
     FROM local_media_assets a
     LEFT JOIN meals m ON m.id = a.meal_id
     WHERE a.capture_date = ? ${where}
     ORDER BY a.captured_at DESC`,
    date,
  );
  return rows.map((row) => {
    const parsedEstimate = parseEstimate(row.ai_estimate_json);
    const estimate: AuditEntry["estimate"] =
      parsedEstimate || row.meal_name != null || row.meal_kcal != null
        ? {
            ...parsedEstimate,
            name: parsedEstimate?.name ?? row.meal_name ?? undefined,
            kcal: parsedEstimate?.kcal ?? row.meal_kcal ?? undefined,
            protein_g: parsedEstimate?.protein_g ?? row.meal_protein_g ?? undefined,
            carbs_g: parsedEstimate?.carbs_g ?? row.meal_carbs_g ?? undefined,
            fat_g: parsedEstimate?.fat_g ?? row.meal_fat_g ?? undefined,
          }
        : null;
    return {
      id: row.local_asset_id,
      capturedAt: row.captured_at,
      captureDate: row.capture_date,
      photoSource: row.photo_source,
      uri: row.uri,
      verdict: row.verdict,
      labels: parseLabels(row.labels_json),
      aiState: row.scan_status,
      classification: row.ai_classification,
      confidence: row.ai_confidence,
      estimate,
      remotePhotoId: row.remote_photo_id,
      mealId: row.meal_id,
      thumbUri: row.thumb_uri,
      error: row.last_error,
      classifiedAt: row.classified_at,
      aiAt: row.ai_at,
    };
  });
}

export async function summarizeAuditDay(db: SQLiteDatabase, localDate: string): Promise<DayPhotoSummary> {
  const row = await db.getFirstAsync<{
    checked: number;
    lookLikeFood: number;
    analyzed: number;
    waiting: number;
    logged: number;
  }>(
    `SELECT COUNT(*) AS checked,
            SUM(CASE WHEN verdict IN ('food', 'workout', 'uncertain') THEN 1 ELSE 0 END) AS lookLikeFood,
            SUM(CASE WHEN scan_status IN ('meal', 'workout', 'ignore', 'not_meal', 'none')
                       OR (ai_at IS NOT NULL AND scan_status NOT IN ('queued', 'pending', 'error', 'not_sent', 'duplicate'))
                     THEN 1 ELSE 0 END) AS analyzed,
            SUM(CASE WHEN scan_status IN ('queued', 'pending', 'error') THEN 1 ELSE 0 END) AS waiting,
            SUM(CASE WHEN scan_status = 'meal'
                       OR (meal_id IS NOT NULL AND scan_status NOT IN ('excluded', 'duplicate'))
                     THEN 1 ELSE 0 END) AS logged
     FROM local_media_assets
     WHERE capture_date = ?`,
    localDate,
  );
  return {
    checked: Number(row?.checked) || 0,
    lookLikeFood: Number(row?.lookLikeFood) || 0,
    analyzed: Number(row?.analyzed) || 0,
    waiting: Number(row?.waiting) || 0,
    logged: Number(row?.logged) || 0,
  };
}

export function formatDayPhotoSummary(summary: Pick<DayPhotoSummary, "checked" | "analyzed" | "logged">): string {
  return `${summary.checked} photos - ${summary.analyzed} analyzed - ${summary.logged} logged`;
}

function parseLabels(raw: string | null): { id: string; confidence: number }[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is { id: string; confidence: number } => {
      if (!item || typeof item !== "object") return false;
      const label = item as { id?: unknown; confidence?: unknown };
      return typeof label.id === "string" && typeof label.confidence === "number";
    });
  } catch {
    return [];
  }
}

function parseEstimate(raw: string | null): AuditEntry["estimate"] {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as AuditEntry["estimate"];
  } catch {
    return null;
  }
}

export async function summarizeHistoryWindow(
  db: SQLiteDatabase,
  days: number,
  now = new Date(),
): Promise<HistoryWindowCounts> {
  const clamped = Math.min(365, Math.max(1, Math.round(days)));
  const sinceDate = addDays(localDateISO(now), -(clamped - 1));
  const photosRow = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM local_media_assets WHERE capture_date IS NOT NULL AND capture_date >= ?`,
    sinceDate,
  );
  const mealsRow = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM meals WHERE substr(local_date, 1, 10) >= ?`,
    sinceDate,
  );
  const activityRow = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM daily_activity WHERE local_date >= ?`,
    sinceDate,
  );
  const workoutsRow = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM workouts WHERE substr(local_date, 1, 10) >= ?`,
    sinceDate,
  );
  const weightsRow = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM weights WHERE local_date >= ?`,
    sinceDate,
  );
  return {
    photos: Number(photosRow?.n) || 0,
    meals: Number(mealsRow?.n) || 0,
    healthRecords: (Number(activityRow?.n) || 0) + (Number(workoutsRow?.n) || 0) + (Number(weightsRow?.n) || 0),
  };
}
