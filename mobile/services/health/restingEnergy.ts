import { RESTING_ESTIMATE_LOOKBACK_DAYS, mergeRestingEnergyDays, restingEnergyLookback, type RestingEnergyDay } from "@fitlogr/shared";
import { openFitlogrDatabase, readSetting } from "../db";
import { HealthKitProvider } from "./healthkit";
import { getHealthProvider } from "./runtime";
import { APPLE_HEALTH_DISABLED_KEY } from "./sync";

export type RestingEnergyLive = "merged" | "disconnected" | "unavailable" | "off" | "failed";

export interface RestingEnergyRead {
  days: RestingEnergyDay[];
  live: RestingEnergyLive;
}

/**
 * Saved `daily_activity.resting_kcal` for the lookback, with a live Apple Health
 * Resting Energy query laid on top when HealthKit is connected.
 */
export async function readRestingEnergyForEstimate(today: string): Promise<RestingEnergyRead> {
  const db = await openFitlogrDatabase();
  const earliest = restingEnergyLookback(today).start;
  const local = await readLocalResting(db, earliest, today);
  if ((await readSetting(db, APPLE_HEALTH_DISABLED_KEY)) === "1") {
    return { days: local, live: "disconnected" };
  }
  try {
    const provider = getHealthProvider();
    if (!(provider instanceof HealthKitProvider) || !(await provider.isAvailable())) {
      return { days: local, live: "unavailable" };
    }
    let permission = await provider.getPermissionState();
    if (permission === "not_determined") permission = await provider.requestPermissions();
    if (permission !== "authorized") return { days: local, live: "off" };
    const live = await provider.queryRestingEnergyDays(RESTING_ESTIMATE_LOOKBACK_DAYS, today);
    return { days: mergeRestingEnergyDays(local, live), live: "merged" };
  } catch {
    return { days: local, live: "failed" };
  }
}

async function readLocalResting(
  db: Awaited<ReturnType<typeof openFitlogrDatabase>>,
  earliest: string,
  today: string,
): Promise<RestingEnergyDay[]> {
  const rows = await db.getAllAsync<{ local_date: string; resting_kcal: number | null }>(
    `SELECT substr(local_date, 1, 10) AS local_date, resting_kcal
     FROM daily_activity
     WHERE substr(local_date, 1, 10) >= ? AND substr(local_date, 1, 10) < ?`,
    earliest,
    today,
  );
  return rows.map((row) => ({ date: row.local_date, restingKcal: row.resting_kcal }));
}
