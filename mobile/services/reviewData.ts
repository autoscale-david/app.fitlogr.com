import type { SQLiteDatabase } from "expo-sqlite";
import {
  buildReviewDay,
  dailyCalorieExpenditure,
  eachCalendarDate,
  parseSnapshotJson,
  type CaloriePlanSettings,
  type ReviewDay,
} from "@fitlogr/shared";

interface MealTotals {
  local_date: string;
  eaten: number | null;
  protein: number | null;
  carbs: number | null;
  fat: number | null;
}

interface WorkoutTotals {
  local_date: string;
  kcal: number | null;
}

interface ActivityRow {
  local_date: string;
  active_kcal: number | null;
  resting_kcal: number | null;
}

interface WeightRow {
  local_date: string;
  weight_kg: number | null;
}

interface SnapshotRow {
  local_date: string;
  snapshot_json: string;
}

/**
 * One pass over local meals, workouts, HealthKit activity, weigh-ins, and frozen plans.
 * Synced history already lives in these tables, so the charts do not wait on the network.
 */
export async function queryReviewDays(
  db: SQLiteDatabase,
  settings: CaloriePlanSettings,
  from: string,
  to: string,
  today: string,
): Promise<ReviewDay[]> {
  const meals = await db.getAllAsync<MealTotals>(
    `SELECT substr(local_date, 1, 10) AS local_date,
            SUM(calories_kcal) AS eaten,
            SUM(protein_g) AS protein,
            SUM(carbs_g) AS carbs,
            SUM(fat_g) AS fat
     FROM meals
     WHERE substr(local_date, 1, 10) >= ? AND substr(local_date, 1, 10) <= ?
     GROUP BY substr(local_date, 1, 10)`,
    from,
    to,
  );
  const workouts = await db.getAllAsync<WorkoutTotals>(
    `SELECT substr(local_date, 1, 10) AS local_date, SUM(calories_kcal) AS kcal
     FROM workouts
     WHERE substr(local_date, 1, 10) >= ? AND substr(local_date, 1, 10) <= ?
     GROUP BY substr(local_date, 1, 10)`,
    from,
    to,
  );
  const activity = await db.getAllAsync<ActivityRow>(
    `SELECT substr(local_date, 1, 10) AS local_date, active_kcal, resting_kcal
     FROM daily_activity
     WHERE substr(local_date, 1, 10) >= ? AND substr(local_date, 1, 10) <= ?`,
    from,
    to,
  );
  const weights = await db.getAllAsync<WeightRow>(
    `SELECT substr(local_date, 1, 10) AS local_date, weight_kg
     FROM weights
     WHERE substr(local_date, 1, 10) >= ? AND substr(local_date, 1, 10) <= ?`,
    from,
    to,
  );
  const snapshots = await db.getAllAsync<SnapshotRow>(
    `SELECT substr(local_date, 1, 10) AS local_date, snapshot_json
     FROM day_plans
     WHERE substr(local_date, 1, 10) >= ? AND substr(local_date, 1, 10) <= ?`,
    from,
    to,
  );

  const mealBy = new Map(meals.map((row) => [row.local_date, row]));
  const workoutBy = new Map(workouts.map((row) => [row.local_date, numberOrZero(row.kcal)]));
  const activityBy = new Map(activity.map((row) => [row.local_date, row]));
  const weightBy = new Map(weights.map((row) => [row.local_date, row.weight_kg]));
  const snapshotBy = new Map(snapshots.map((row) => [row.local_date, parseSnapshotJson(row.snapshot_json)]));

  return eachCalendarDate(from, to).map((date) => {
    const meal = mealBy.get(date);
    const activityRow = activityBy.get(date);
    const energy = dailyCalorieExpenditure({
      activeCaloriesKcal: activityRow && activityRow.active_kcal != null ? activityRow.active_kcal : null,
      restingCaloriesKcal: activityRow?.resting_kcal ?? null,
      workoutCaloriesKcal: workoutBy.get(date) ?? 0,
    });
    return buildReviewDay({
      date,
      today,
      eatenKcal: numberOrZero(meal?.eaten),
      proteinG: numberOrZero(meal?.protein),
      carbsG: numberOrZero(meal?.carbs),
      fatG: numberOrZero(meal?.fat),
      activeBurnKcal: energy.activeCaloriesKcal,
      weightKg: weightBy.get(date) ?? null,
      settings,
      storedSnapshot: snapshotBy.get(date) ?? null,
    });
  });
}

function numberOrZero(value: number | null | undefined): number {
  return value == null || !Number.isFinite(value) ? 0 : value;
}
