import type { SQLiteDatabase } from "expo-sqlite";
import { api } from "./api";
import {
  buildDayDebugData,
  buildEventDebugData,
  buildGlobalDebugData,
  formatDebugDayCounts,
  linkedWorkoutForEvent,
} from "./debugCopy";
import { listLibraryPhotosForLocalDate, readDebugJpeg } from "./debugPhotoBytes";
import {
  collectDebugPhotos,
  DEBUG_DAY_PHOTO_CAP,
  DEBUG_GLOBAL_PHOTO_CAP,
  storedDebugPhoto,
  selectGlobalDebugDate,
  todayLocalDate,
  uploadDebugCase,
  type DebugPhotoRef,
  type DebugUploadClient,
} from "./debugUpload";
import { calendarDay } from "./dates";
import { collectRuntimeDiagnostics, readRuntimeDiagnostics } from "./diagnostics";
import { openFitlogrDatabase } from "./db";
import { listPasses } from "./engine/activity";
import { dayHealth, listAuditDays, listAuditEntries, type AuditEntry, type DayHealth } from "./engine/auditQuery";
import { listDebug } from "./engine/debugLog";
import { libraryAccess } from "./photos/library";
import { listPhotoErrorReports, listRecentPhotoErrorReports, type PhotoErrorReport } from "./photos/errorReports";

export async function uploadGlobalForDebugging(onProgress: (label: string) => void): Promise<string> {
  onProgress("Uploading...");
  const db = await openFitlogrDatabase();
  const today = todayLocalDate();
  const days = await listAuditDays(db).catch(() => []);
  const localDate = selectGlobalDebugDate(days, today);
  const [entries, health, reports, logs, passes, outbox, diagnostics] = await Promise.all([
    listAuditEntries(db, localDate, "all").catch(() => [] as AuditEntry[]),
    dayHealth(db, localDate).catch(() => null),
    listPhotoErrorReports(db, localDate).catch(() => [] as PhotoErrorReport[]),
    safeLogs(db),
    safePasses(db),
    recentOutbox(db),
    collectRuntimeDiagnostics().catch(() => readRuntimeDiagnostics()),
  ]);
  const recentReports = await listRecentPhotoErrorReports(db).catch(() => reports);
  const library = await libraryPhotos(localDate, DEBUG_GLOBAL_PHOTO_CAP);
  const events = eventsFor(entries, health, reports);
  const collected = collectDebugPhotos(entries.map((row) => storedDebugPhoto(row, localDate)), library.photos, DEBUG_GLOBAL_PHOTO_CAP);
  const result = await uploadDebugCase({
    localDate,
    scope: "global",
    photos: collected.photos,
    payload: {
      ...buildGlobalDebugData({
        exportedAt: new Date().toISOString(),
        diagnostics,
        days,
        passes,
        entries: logs,
        reports: recentReports,
      }),
      focusDate: localDate,
      focusDay: dayPayload(localDate, entries, health, events),
      outbox,
      photosOmitted: collected.omitted,
      libraryAccess: library.access,
      libraryWindow: library.window,
      libraryError: library.error,
      libraryAssets: library.photos.slice(0, 200).map((photo) => ({
        assetId: photo.assetId,
        filename: photo.filename,
        localDate: photo.localDate,
      })),
    },
    client: phoneClient(onProgress),
  });
  return result.reference;
}

export async function uploadDayForDebugging(localDate: string, onProgress: (label: string) => void): Promise<string> {
  onProgress("Uploading...");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(localDate)) throw new Error("This day is missing a date.");
  const db = await openFitlogrDatabase();
  const bundle = await dayBundle(db, localDate);
  const library = await libraryPhotos(localDate, DEBUG_DAY_PHOTO_CAP);
  const collected = collectDebugPhotos(
    bundle.entries.map((row) => storedDebugPhoto(row, localDate)),
    library.photos,
    DEBUG_DAY_PHOTO_CAP,
  );
  const result = await uploadDebugCase({
    localDate,
    scope: "day",
    photos: collected.photos,
    payload: {
      ...dayPayload(localDate, bundle.entries, bundle.health, bundle.events),
      logs: bundle.logs,
      passes: bundle.passes,
      outbox: bundle.outbox,
      reports: bundle.reports,
      photosOmitted: collected.omitted,
      libraryAccess: library.access,
      libraryWindow: library.window,
      libraryError: library.error,
      libraryAssets: library.photos.slice(0, 200).map((photo) => ({
        assetId: photo.assetId,
        filename: photo.filename,
        localDate: photo.localDate,
      })),
    },
    client: phoneClient(onProgress),
  });
  return result.reference;
}

export async function uploadEventForDebugging(screenDate: string, assetId: string, onProgress: (label: string) => void): Promise<string> {
  onProgress("Uploading...");
  const db = await openFitlogrDatabase();
  const screenRows = /^\d{4}-\d{2}-\d{2}$/.test(screenDate) ? await listAuditEntries(db, screenDate, "all").catch(() => []) : [];
  const row = screenRows.find((entry) => entry.id === assetId);
  if (!row) throw new Error("This photo is not in the local log.");
  const localDate = calendarDay(row.captureDate) || screenDate;
  const [health, reports, logs, passes, outbox] = await Promise.all([
    dayHealth(db, localDate).catch(() => null),
    listPhotoErrorReports(db, localDate).catch(() => [] as PhotoErrorReport[]),
    safeLogs(db),
    safePasses(db),
    recentOutbox(db),
  ]);
  const input = eventsFor([row], health, reports)[0]!;
  const photo = storedDebugPhoto(row, localDate);
  const result = await uploadDebugCase({
    localDate,
    scope: "event",
    photos: [photo],
    payload: {
      ...buildEventDebugData(input),
      logs,
      passes,
      outbox,
    },
    client: phoneClient(onProgress),
  });
  return result.reference;
}

function phoneClient(onProgress: (label: string) => void): DebugUploadClient {
  return {
    onProgress,
    readPhoto: readDebugJpeg,
    createCase: async (body) => {
      const created = await api.send<{ case_id?: unknown; reference?: unknown; expires_at?: unknown }>("POST", "/debug/cases", body);
      if (!created || typeof created.case_id !== "string" || typeof created.reference !== "string" || typeof created.expires_at !== "string") {
        throw new Error("Debug upload did not return a case id.");
      }
      return { case_id: created.case_id, reference: created.reference, expires_at: created.expires_at };
    },
    uploadPhoto: async (caseId, photo) => {
      await api.send("POST", `/debug/cases/${encodeURIComponent(caseId)}/photos`, photo);
    },
  };
}

async function dayBundle(db: SQLiteDatabase, localDate: string) {
  const [entries, health, reports, logs, passes, outbox] = await Promise.all([
    listAuditEntries(db, localDate, "all"),
    dayHealth(db, localDate).catch(() => null),
    listPhotoErrorReports(db, localDate).catch(() => [] as PhotoErrorReport[]),
    safeLogs(db),
    safePasses(db),
    recentOutbox(db),
  ]);
  return { entries, health, reports, logs, passes, outbox, events: eventsFor(entries, health, reports) };
}

function dayPayload(localDate: string, entries: readonly AuditEntry[], health: DayHealth | null, events: ReturnType<typeof eventsFor>) {
  const photoWorkouts = entries.filter((row) => row.aiState === "workout" || row.classification === "workout").length;
  const counts = {
    photos: entries.length,
    meals: health?.meals.length ?? 0,
    workouts: Math.max(health?.workouts.length ?? 0, photoWorkouts),
  };
  return {
    ...buildDayDebugData({ date: localDate, counts, health, events }),
    summary: formatDebugDayCounts(counts),
  };
}

function eventsFor(rows: readonly AuditEntry[], health: DayHealth | null, reports: readonly PhotoErrorReport[]) {
  return rows.map((row) => ({
    row,
    mealName: health?.meals.find((meal) => meal.id === row.mealId)?.name ?? row.estimate?.name ?? null,
    workout: linkedWorkoutForEvent(row.capturedAt, health?.workouts ?? []),
    reports: reports.filter((report) => report.localAssetId === row.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
  }));
}

async function libraryPhotos(localDate: string, cap: number): Promise<{ photos: DebugPhotoRef[]; access: string; window: string | null; error: string | null }> {
  try {
    const access = await libraryAccess(false);
    if (access !== "full" && access !== "limited") return { photos: [], access, window: null, error: null };
    const listed = await listLibraryPhotosForLocalDate(localDate, cap);
    return { photos: listed.photos, access, window: listed.window, error: listed.error ?? null };
  } catch (error) {
    return {
      photos: [],
      access: "unknown",
      window: null,
      error: error instanceof Error ? error.message : "Could not read the photo library.",
    };
  }
}

async function safeLogs(db: SQLiteDatabase) {
  try {
    return await listDebug(db);
  } catch {
    return [];
  }
}

async function safePasses(db: SQLiteDatabase) {
  try {
    return await listPasses(db);
  } catch {
    return [];
  }
}

async function recentOutbox(db: SQLiteDatabase): Promise<Record<string, unknown>[]> {
  try {
    return await db.getAllAsync<Record<string, unknown>>(
      `SELECT id, entity_type, entity_id, method, path, payload_json, retry_count, created_at
       FROM sync_outbox
       ORDER BY created_at DESC
       LIMIT 40`,
    );
  } catch {
    return [];
  }
}
