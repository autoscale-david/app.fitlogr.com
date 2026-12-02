import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AI_PHOTO_CONSENT_VERSION, type AnalyzePhotoResponse } from "@fitlogr/shared";

const { uploadJpegs } = vi.hoisted(() => ({ uploadJpegs: vi.fn() }));

vi.mock("../api", () => {
  class ApiError extends Error {
    status: number;
    code: string;
    retryAfterSeconds?: number;
    constructor(status: number, code: string, message: string) {
      super(message);
      this.status = status;
      this.code = code;
    }
  }
  class OfflineError extends Error {}
  class SessionExpired extends Error {}
  return {
    api: { uploadJpegs, send: vi.fn(), uploadJpeg: vi.fn() },
    ApiError,
    OfflineError,
    SessionExpired,
  };
});

vi.mock("expo-file-system", () => ({
  File: class {
    constructor() {
      throw new Error("file stub");
    }
  },
  Directory: class {
    exists = false;
    create() {}
  },
  Paths: { document: { uri: "file:///documents/" } },
}));

import { groupedAnalysisLogMessage, importPhotoGroup, scanLoggedMealLine } from "./upload";

function database() {
  const raw = new DatabaseSync(":memory:");
  raw.exec(`
    CREATE TABLE settings (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
    CREATE TABLE meals (
      id TEXT PRIMARY KEY NOT NULL,
      local_date TEXT NOT NULL,
      name TEXT NOT NULL,
      eaten_at TEXT NOT NULL,
      calories_kcal REAL NOT NULL,
      protein_g REAL NOT NULL,
      carbs_g REAL NOT NULL,
      fat_g REAL NOT NULL,
      badge TEXT NOT NULL,
      meal_type TEXT NOT NULL DEFAULT 'meal',
      timezone TEXT NOT NULL DEFAULT 'UTC',
      is_user_edited INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT '',
      pending_create INTEGER NOT NULL DEFAULT 0,
      photo_id TEXT,
      photo_ids_json TEXT NOT NULL DEFAULT '[]',
      photo_urls_json TEXT NOT NULL DEFAULT '[]'
    );
    CREATE TABLE meal_items (
      id TEXT PRIMARY KEY NOT NULL,
      meal_id TEXT NOT NULL,
      name TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 1,
      unit TEXT NOT NULL DEFAULT 'serving',
      calories_kcal REAL NOT NULL,
      protein_g REAL NOT NULL,
      carbs_g REAL NOT NULL,
      fat_g REAL NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      estimated_grams REAL,
      is_user_edited INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE local_media_assets (
      local_asset_id TEXT PRIMARY KEY NOT NULL,
      uri TEXT,
      content_sha256 TEXT,
      perceptual_hash TEXT,
      captured_at TEXT,
      capture_date TEXT,
      scan_status TEXT NOT NULL,
      remote_photo_id TEXT,
      meal_id TEXT,
      ai_classification TEXT,
      ai_confidence REAL,
      ai_estimate_json TEXT,
      ai_at TEXT,
      thumb_uri TEXT,
      google_pending INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE debug_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      area TEXT NOT NULL,
      message TEXT NOT NULL,
      detail_json TEXT
    );
  `);
  raw.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run("ai_photo_consent_version", AI_PHOTO_CONSENT_VERSION);
  return {
    async execAsync(sql: string) {
      raw.exec(sql);
    },
    async runAsync(sql: string, ...params: unknown[]) {
      return raw.prepare(sql).run(...(params as (string | number | null | Uint8Array)[]));
    },
    async getAllAsync<T>(sql: string, ...params: unknown[]) {
      return raw.prepare(sql).all(...(params as (string | number | null | Uint8Array)[])) as T[];
    },
    async getFirstAsync<T>(sql: string, ...params: unknown[]) {
      return (raw.prepare(sql).get(...(params as (string | number | null | Uint8Array)[])) as T | undefined) ?? null;
    },
    messages() {
      return raw.prepare("SELECT area, message FROM debug_log ORDER BY id ASC").all() as { area: string; message: string }[];
    },
  };
}

function mealResponse(input: {
  sha: string;
  mealId: string;
  name: string;
  kcal: number;
  outcome: "meal" | "attached";
}): AnalyzePhotoResponse {
  const photo = {
    id: `photo-${input.mealId}`,
    status: "analyzed_meal" as const,
    is_meal: true,
    google_media_item_id: null,
    google_status: "none" as const,
    content_sha256: input.sha,
    duplicate_of_photo_id: null,
  };
  const meal = {
    id: input.mealId,
    name: input.name,
    meal_type: "lunch" as const,
    eaten_at: "2026-12-01T20:23:37.074Z",
    local_date: "2026-12-01",
    timezone: "America/Los_Angeles",
    calories_kcal: input.kcal,
    protein_g: 41,
    carbs_g: 43,
    fat_g: 15,
    is_ai_estimate: true,
    is_user_edited: false,
    user_edited_at: null,
    created_at: "2026-12-01T20:23:44.000Z",
    updated_at: "2026-12-01T20:23:44.000Z",
    deleted_at: null,
    photo_id: photo.id,
    photo_ids: [photo.id],
    photo_url: null,
    photo_urls: [],
    items: [
      {
        id: `item-${input.mealId}`,
        meal_id: input.mealId,
        sort_order: 0,
        name: input.name,
        quantity: 1,
        unit: "serving",
        estimated_grams: 350,
        calories_kcal: input.kcal,
        protein_g: 41,
        carbs_g: 43,
        fat_g: 15,
        is_user_edited: false,
        created_at: "2026-12-01T20:23:44.000Z",
        updated_at: "2026-12-01T20:23:44.000Z",
        deleted_at: null,
      },
    ],
  };
  return {
    outcome: "meal",
    classification: "meal",
    photo,
    photos: [photo],
    meal,
    meals: [meal],
    same_meal: input.outcome === "attached",
    groups: [{ photo_indexes: [0], meal_id: input.mealId, outcome: input.outcome }],
  };
}

describe("grouped analysis log", () => {
  beforeEach(() => {
    uploadJpegs.mockReset();
  });

  it("writes the meal name for a grouped save and the merge message next to the scan line", async () => {
    const wrapSha = "b".repeat(64);
    uploadJpegs.mockResolvedValueOnce(mealResponse({
      sha: wrapSha,
      mealId: "meal-wrap-01",
      name: "Chicken Gyro Wrap",
      kcal: 486,
      outcome: "meal",
    }));
    const db = database();
    const saved = await importPhotoGroup(db, {
      photos: [{
        image: { uri: "file://wrap.jpg", bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), sha256: wrapSha, dhash: "ffffffffffffffff", width: 1, height: 1 },
        capturedAt: "2026-12-01T20:23:37.074Z",
        localDate: "2026-12-01",
        source: "device_library",
        assetId: "ph://wrap",
        role: "new",
      }],
    });
    expect(saved.kind).toBe("meal");
    expect(saved.message).toBe("Logged Chicken Gyro Wrap.");
    expect(groupedAnalysisLogMessage(saved.assets[0]!.result, "2026-12-01")).toBe("Meal on 2026-12-01: Chicken Gyro Wrap (486 kcal)");
    expect(scanLoggedMealLine(saved.assets[0]!.result, "2026-12-01")).toBe(
      "Scan logged a meal on 2026-12-01. Meal on 2026-12-01: Chicken Gyro Wrap (486 kcal)",
    );
    expect(db.messages()).toEqual([
      { area: "analysis", message: "Meal on 2026-12-01: Chicken Gyro Wrap (486 kcal)" },
    ]);

    const saladSha = "c".repeat(64);
    uploadJpegs.mockResolvedValueOnce(mealResponse({
      sha: saladSha,
      mealId: "01a23341-4b9c-74f0-9985-0fe50671b8f9",
      name: "Greek Salad",
      kcal: 319,
      outcome: "attached",
    }));
    const merged = await importPhotoGroup(db, {
      candidateMealId: "01a23341-4b9c-74f0-9985-0fe50671b8f9",
      photos: [{
        image: { uri: "file://again.jpg", bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), sha256: saladSha, dhash: "0000000000000001", width: 1, height: 1 },
        capturedAt: "2026-12-01T20:20:00.000Z",
        localDate: "2026-12-01",
        source: "device_library",
        assetId: "ph://again",
        role: "new",
      }],
    });
    expect(merged.assets[0]?.result.message).toBe("Merged with Greek Salad.");
    expect(db.messages().map((row) => row.message)).toEqual([
      "Meal on 2026-12-01: Chicken Gyro Wrap (486 kcal)",
      "Merged with Greek Salad.",
    ]);
    expect(scanLoggedMealLine(merged.assets[0]!.result, "2026-12-01")).toBe(
      "Scan logged a meal on 2026-12-01. Merged with Greek Salad.",
    );
  });
});
