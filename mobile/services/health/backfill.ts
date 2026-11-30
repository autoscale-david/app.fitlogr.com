import { chunkByLocalDate, type HealthSyncRequest } from "@fitlogr/shared";
import { api } from "../api";
import { readSetting, writeSetting } from "../db";
import { readRuntimeDiagnostics } from "../diagnostics";
import { debugLog } from "../engine/debugLog";
import { deviceId } from "../session";
import { applyHealthRecords } from "./local";
import { getHealthProvider } from "./runtime";
import { APPLE_HEALTH_DISABLED_KEY, HEALTH_SYNCED_AT_KEY } from "./sync";
import type { SQLiteDatabase } from "expo-sqlite";

export interface HealthBackfillResult {
  status: "imported" | "unavailable" | "denied" | "empty";
  days: number;
  records: number;
  workouts: number;
  message: string;
}

export async function syncHealthHistory(db: SQLiteDatabase, days: number, options?: { ask?: boolean }): Promise<HealthBackfillResult> {
  const provider = getHealthProvider();
  const window = Math.min(365, Math.max(1, Math.round(days)));
  if ((await readSetting(db, APPLE_HEALTH_DISABLED_KEY)) === "1") {
    await debugLog(db, {
      area: "health",
      message: `Apple Health history import skipped (${window} days): disconnected in app settings.`,
      detail: { days: window },
    });
    return { status: "unavailable", days: window, records: 0, workouts: 0, message: "Apple Health is disconnected." };
  }
  await debugLog(db, {
    area: "health",
    message: `Apple Health history import started (${window} days).`,
    detail: { days: window, ask: options?.ask !== false, providerId: provider.id },
  });
  if (provider.id !== "healthkit") {
    await debugLog(db, {
      area: "health",
      message: `Apple Health history import skipped: provider is ${provider.id}.`,
      detail: { days: window, diagnostics: readRuntimeDiagnostics() },
    });
    return {
      status: "unavailable",
      days: window,
      records: 0,
      workouts: 0,
      message: "Apple Health history import runs in the native iOS preview build. Expo Go does not include HealthKit.",
    };
  }
  try {
    const permission = options?.ask === false ? await provider.getPermissionState() : await provider.requestPermissions();
    if (permission !== "authorized") {
      await debugLog(db, {
        area: "health",
        message: `Apple Health history import skipped: permission is ${permission}.`,
        detail: { days: window, permission, ask: options?.ask !== false },
      });
      return { status: "denied", days: window, records: 0, workouts: 0, message: "Apple Health access is off. Enable weight, calories, steps, and workouts." };
    }
    const batch = await provider.syncHistory(window);
    const workouts = batch.records.filter((record) => record.record_type === "workout").length;
    if (batch.records.length === 0) {
      await debugLog(db, {
        area: "health",
        message: `Apple Health history import found 0 samples in the last ${window} days.`,
        detail: { days: window },
      });
      return { status: "empty", days: window, records: 0, workouts: 0, message: `No Apple Health samples in the last ${window} days.` };
    }
    const id = await deviceId();
    const chunks = chunkByLocalDate(batch.records, 14).flatMap((chunk) => splitPayload(chunk, 200));
    for (const records of chunks) {
      const body: HealthSyncRequest = { device_id: id, records, checkpoints: [] };
      await api.send("POST", "/health/sync", body);
      await applyHealthRecords(db, records);
    }
    await writeSetting(db, HEALTH_SYNCED_AT_KEY, new Date().toISOString());
    await debugLog(db, {
      area: "health",
      message: `Apple Health history imported ${batch.records.length} records (${workouts} workouts) over ${window} days.`,
      detail: { days: window, records: batch.records.length, workouts, chunks: chunks.length },
    });
    return {
      status: "imported",
      days: window,
      records: batch.records.length,
      workouts,
      message: `Imported ${batch.records.length} Apple Health records from the last ${window} days.`,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await debugLog(db, {
      area: "health",
      message: `Apple Health history import failed (${window} days): ${message}`,
      detail: { days: window, error: message },
    });
    throw error;
  }
}

function splitPayload<T>(records: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < records.length; index += size) chunks.push(records.slice(index, index + size));
  return chunks;
}
