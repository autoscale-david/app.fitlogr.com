import type { HealthSyncRecord } from "@fitlogr/shared";
import { api } from "./api";
import { openFitlogrDatabase } from "./db";
import {
  clearLocalDay,
  healthRecordsForLocalDate,
  localDaysBack,
  rebuildSummary,
  resetAndRebuildDay,
  type RebuildPhase,
  type RebuildResult,
} from "./debugRebuildPlan";
import { runPhotoPipeline } from "./engine/photoPass";
import { applyHealthRecords } from "./health/local";
import { getHealthProvider } from "./health/runtime";
import { deviceId } from "./session";
import { syncAccount } from "./sync";

export { rebuildSummary, resetAndRebuildDay, type RebuildPhase, type RebuildResult };

export async function reimportHealthDay(db: Awaited<ReturnType<typeof openFitlogrDatabase>>, localDate: string): Promise<{ records: number; workouts: number }> {
  const provider = getHealthProvider();
  if (provider.id === "unsupported") return { records: 0, workouts: 0 };
  const permission = await provider.getPermissionState();
  if (permission !== "authorized") return { records: 0, workouts: 0 };
  const batch = await provider.syncHistory(localDaysBack(localDate) + 1);
  const records = healthRecordsForLocalDate(batch.records, localDate);
  if (records.length === 0) return { records: 0, workouts: 0 };
  const id = await deviceId();
  await api.send("POST", "/health/sync", { device_id: id, records, checkpoints: [] });
  await applyHealthRecords(db, records as HealthSyncRecord[]);
  return {
    records: records.length,
    workouts: records.filter((record) => record.record_type === "workout").length,
  };
}

export async function performResetAndRebuild(localDate: string, onPhase?: (phase: RebuildPhase) => void): Promise<RebuildResult> {
  const db = await openFitlogrDatabase();
  return resetAndRebuildDay(
    localDate,
    {
      resetServer: (date) =>
        api.send<{ meals: number; photos: number; workouts: number }>("POST", "/debug/reset-day", { local_date: date }),
      clearLocal: (date) => clearLocalDay(db, date),
      scanDay: async (date) => {
        const result = await runPhotoPipeline(db, {
          budgetMs: 180_000,
          ask: true,
          trigger: "rebuild",
          onlyLocalDate: date,
          ignoreResume: true,
          forceReanalyze: true,
        });
        return { meals: result.counts.meals, analysed: result.counts.analysed };
      },
      reimportHealth: (date) => reimportHealthDay(db, date),
      sync: () => syncAccount(db, true).then(() => undefined),
    },
    onPhase,
  );
}
