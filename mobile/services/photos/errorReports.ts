import type { SQLiteDatabase } from "expo-sqlite";
import type { ExpectedErrorCategory, PhotoErrorReportRequest } from "@fitlogr/shared";
import { randomUuid } from "../encoding";

export interface PhotoErrorReport {
  id: string;
  localAssetId: string;
  remotePhotoId: string | null;
  captureDate: string;
  expectedCategory: ExpectedErrorCategory;
  expectedLabel: string;
  expectedCaloriesKcal: number | null;
  expectedProteinG: number | null;
  expectedCarbsG: number | null;
  expectedFatG: number | null;
  createdAt: string;
}

export interface PhotoErrorReportInput {
  localAssetId: string;
  remotePhotoId: string | null;
  captureDate: string;
  expectedCategory: ExpectedErrorCategory;
  expectedLabel: string;
  expectedCaloriesKcal: number | null;
  expectedProteinG: number | null;
  expectedCarbsG: number | null;
  expectedFatG: number | null;
}

const CREATE_SQL = `
CREATE TABLE IF NOT EXISTS photo_error_reports (
  id TEXT PRIMARY KEY NOT NULL,
  local_asset_id TEXT NOT NULL,
  remote_photo_id TEXT,
  capture_date TEXT NOT NULL,
  expected_category TEXT NOT NULL,
  expected_label TEXT NOT NULL DEFAULT '',
  expected_calories_kcal REAL,
  expected_protein_g REAL,
  expected_carbs_g REAL,
  expected_fat_g REAL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_photo_error_reports_asset ON photo_error_reports(local_asset_id, created_at);
CREATE INDEX IF NOT EXISTS idx_photo_error_reports_date ON photo_error_reports(capture_date);
`;

export async function ensurePhotoErrorReportTable(db: SQLiteDatabase): Promise<void> {
  await db.execAsync(CREATE_SQL);
}

export async function listRecentPhotoErrorReports(db: SQLiteDatabase, limit = 100): Promise<PhotoErrorReport[]> {
  await ensurePhotoErrorReportTable(db);
  const rows = await db.getAllAsync<ReportRow>(
    `SELECT id, local_asset_id, remote_photo_id, capture_date, expected_category, expected_label,
            expected_calories_kcal, expected_protein_g, expected_carbs_g, expected_fat_g, created_at
     FROM photo_error_reports
     ORDER BY created_at DESC
     LIMIT ?`,
    limit,
  );
  return rows.map(toReport);
}

export async function listPhotoErrorReports(db: SQLiteDatabase, captureDate: string): Promise<PhotoErrorReport[]> {
  await ensurePhotoErrorReportTable(db);
  const rows = await db.getAllAsync<ReportRow>(
    `SELECT id, local_asset_id, remote_photo_id, capture_date, expected_category, expected_label,
            expected_calories_kcal, expected_protein_g, expected_carbs_g, expected_fat_g, created_at
     FROM photo_error_reports
     WHERE capture_date = ?
     ORDER BY created_at DESC`,
    captureDate,
  );
  return rows.map(toReport);
}

export function latestReportByAsset(reports: readonly PhotoErrorReport[]): Map<string, PhotoErrorReport> {
  const map = new Map<string, PhotoErrorReport>();
  for (const report of reports) {
    if (!map.has(report.localAssetId)) map.set(report.localAssetId, report);
  }
  return map;
}

/**
 * Writes the report on this phone first. A failed send is queued and does not undo the local row.
 */
export async function savePhotoErrorReport(
  db: SQLiteDatabase,
  input: PhotoErrorReportInput,
  hooks: {
    id?: string;
    now?: Date;
    send: (body: PhotoErrorReportRequest) => Promise<void>;
  },
): Promise<PhotoErrorReport> {
  await ensurePhotoErrorReportTable(db);
  const report: PhotoErrorReport = {
    id: hooks.id ?? newId(),
    localAssetId: input.localAssetId,
    remotePhotoId: input.remotePhotoId,
    captureDate: input.captureDate,
    expectedCategory: input.expectedCategory,
    expectedLabel: input.expectedLabel.trim().slice(0, 120),
    expectedCaloriesKcal: input.expectedCaloriesKcal,
    expectedProteinG: input.expectedProteinG,
    expectedCarbsG: input.expectedCarbsG,
    expectedFatG: input.expectedFatG,
    createdAt: (hooks.now ?? new Date()).toISOString(),
  };
  await db.runAsync(
    `INSERT INTO photo_error_reports (
       id, local_asset_id, remote_photo_id, capture_date, expected_category, expected_label,
       expected_calories_kcal, expected_protein_g, expected_carbs_g, expected_fat_g, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    report.id,
    report.localAssetId,
    report.remotePhotoId,
    report.captureDate,
    report.expectedCategory,
    report.expectedLabel,
    report.expectedCaloriesKcal,
    report.expectedProteinG,
    report.expectedCarbsG,
    report.expectedFatG,
    report.createdAt,
  );
  const body = toRequest(report);
  try {
    await hooks.send(body);
  } catch (error) {
    if (shouldQueue(error)) {
      try {
        await enqueuePhotoErrorReport(db, report.id, body);
      } catch {
        // The phone already has the report. A queue miss is retried the next time this screen saves.
      }
    }
  }
  return report;
}

export async function enqueuePhotoErrorReport(db: SQLiteDatabase, reportId: string, payload: PhotoErrorReportRequest): Promise<void> {
  await db.runAsync("DELETE FROM sync_outbox WHERE entity_type = ? AND entity_id = ?", "photo_error_report", reportId);
  await db.runAsync(
    `INSERT INTO sync_outbox (id, entity_type, entity_id, method, path, payload_json, retry_count, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
    newId(),
    "photo_error_report",
    reportId,
    "POST",
    "/photos/error-reports",
    JSON.stringify(payload),
    new Date().toISOString(),
  );
}

export function shouldQueue(error: unknown): boolean {
  if (!error || typeof error !== "object") return true;
  const name = "name" in error && typeof error.name === "string" ? error.name : "";
  if (name === "OfflineError" || name === "SessionExpired") return true;
  const status = "status" in error && typeof error.status === "number" ? error.status : null;
  if (status == null) return true;
  return status >= 500 || status === 429;
}

function toRequest(report: PhotoErrorReport): PhotoErrorReportRequest {
  return {
    id: report.id,
    local_asset_id: report.localAssetId,
    photo_id: report.remotePhotoId,
    capture_date: report.captureDate,
    expected_category: report.expectedCategory,
    expected_label: report.expectedLabel,
    expected_calories_kcal: report.expectedCaloriesKcal,
    expected_protein_g: report.expectedProteinG,
    expected_carbs_g: report.expectedCarbsG,
    expected_fat_g: report.expectedFatG,
    created_at: report.createdAt,
  };
}

function newId(): string {
  const bytes = new Uint8Array(16);
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.getRandomValues === "function") cryptoApi.getRandomValues(bytes);
  else {
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  }
  return randomUuid(bytes);
}

interface ReportRow {
  id: string;
  local_asset_id: string;
  remote_photo_id: string | null;
  capture_date: string;
  expected_category: string;
  expected_label: string;
  expected_calories_kcal: number | null;
  expected_protein_g: number | null;
  expected_carbs_g: number | null;
  expected_fat_g: number | null;
  created_at: string;
}

function toReport(row: ReportRow): PhotoErrorReport {
  const category = row.expected_category === "workout" || row.expected_category === "none" ? row.expected_category : "meal";
  return {
    id: row.id,
    localAssetId: row.local_asset_id,
    remotePhotoId: row.remote_photo_id,
    captureDate: row.capture_date,
    expectedCategory: category,
    expectedLabel: row.expected_label,
    expectedCaloriesKcal: row.expected_calories_kcal,
    expectedProteinG: row.expected_protein_g,
    expectedCarbsG: row.expected_carbs_g,
    expectedFatG: row.expected_fat_g,
    createdAt: row.created_at,
  };
}
