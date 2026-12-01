import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { findLocalDuplicate } from "./dedup";
import { formatDayPhotoSummary, listAuditEntries, summarizeAuditDay } from "../engine/auditQuery";
import { saveAuditRow } from "../engine/audit";

function createTestDb() {
  const raw = new DatabaseSync(":memory:");
  raw.exec(`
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
      photo_id TEXT
    );
    CREATE TABLE local_media_assets (
      local_asset_id TEXT PRIMARY KEY NOT NULL,
      uri TEXT,
      content_sha256 TEXT,
      perceptual_hash TEXT,
      captured_at TEXT,
      capture_date TEXT,
      photo_source TEXT,
      scan_status TEXT NOT NULL,
      verdict TEXT,
      labels_json TEXT,
      classifier_id TEXT,
      policy_version TEXT,
      classified_at TEXT,
      ai_classification TEXT,
      ai_confidence REAL,
      ai_estimate_json TEXT,
      ai_at TEXT,
      remote_photo_id TEXT,
      meal_id TEXT,
      thumb_uri TEXT,
      last_error TEXT,
      google_pending INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );
  `);
  return {
    raw,
    async execAsync(sql: string) {
      raw.exec(sql);
    },
    async runAsync(sql: string, ...params: unknown[]) {
      return raw.prepare(sql).run(...(params as (string | number | null | Uint8Array)[]));
    },
    async getAllAsync<T>(sql: string, ...params: unknown[]): Promise<T[]> {
      return raw.prepare(sql).all(...(params as (string | number | null | Uint8Array)[])) as T[];
    },
    async getFirstAsync<T>(sql: string, ...params: unknown[]): Promise<T | null> {
      const row = raw.prepare(sql).get(...(params as (string | number | null | Uint8Array)[])) as T | undefined;
      return row ?? null;
    },
  };
}

describe("findLocalDuplicate (manual-pick <-> autoscan dedup)", () => {
  it("prevents autoscan from creating a second meal after a manual pick saved with ph:// assetId", async () => {
    const db = createTestDb();
    db.raw.exec(`
      INSERT INTO local_media_assets (local_asset_id, content_sha256, perceptual_hash, captured_at, capture_date, scan_status, remote_photo_id, meal_id, updated_at)
      VALUES ('ph://yogurt-1', '${"a".repeat(64)}', '0123456789abcdef', '2026-11-29T19:41:10.000Z', '2026-11-29', 'meal', 'photo-1', 'meal-1', '2026-11-29T19:42:00.000Z');
    `);
    const match = await findLocalDuplicate(db as never, {
      assetId: "ph://yogurt-1",
      sha256: "b".repeat(64),
      dhash: "0123456789abcdef",
      capturedAt: "2026-11-29T19:41:10.000Z",
      localDate: "2026-11-29",
    });
    expect(match).toMatchObject({
      kind: "duplicate",
      mealId: "meal-1",
      remotePhotoId: "photo-1",
      preserveExistingRow: true,
    });
  });

  it("prevents autoscan duplicate when manual pick was stored under temp sha256 or only synced into meals", async () => {
    const db = createTestDb();
    // Manual pick synced into `meals` at 11:41:10 PT (19:41:10Z), without matching ph:// id or sha256.
    db.raw.exec(`
      INSERT INTO meals (id, local_date, name, eaten_at, calories_kcal, protein_g, carbs_g, fat_g, badge, photo_id)
      VALUES ('meal-yogurt', '2026-11-29', 'Yogurt bowl with granola', '2026-11-29T19:41:10.000Z', 541, 24, 68, 18, 'ai', 'photo-yogurt');
    `);
    const match = await findLocalDuplicate(db as never, {
      assetId: "ph://yogurt-library-id",
      sha256: "c".repeat(64),
      dhash: null,
      capturedAt: "2026-11-29T19:41:11.000Z",
      localDate: "2026-11-29",
    });
    expect(match).toMatchObject({
      kind: "duplicate",
      mealId: "meal-yogurt",
      remotePhotoId: "photo-yogurt",
      reason: "same_moment_meal",
      preserveExistingRow: false,
    });

    const distinct = await findLocalDuplicate(db as never, {
      assetId: "ph://kiwi",
      sha256: "d".repeat(64),
      dhash: "ffffffffffffffff",
      capturedAt: "2026-11-29T19:41:11.000Z",
      localDate: "2026-11-29",
    });
    expect(distinct).toBeNull();
  });

  it("prevents manual re-pick (forceMeal) from duplicating an already-logged autoscan meal, while still allowing Analyze Now on not_sent photos", async () => {
    const db = createTestDb();
    db.raw.exec(`
      INSERT INTO local_media_assets (local_asset_id, content_sha256, perceptual_hash, captured_at, capture_date, scan_status, remote_photo_id, meal_id, updated_at)
      VALUES
        ('ph://logged-meal', '${"d".repeat(64)}', '0000000000000000', '2026-11-29T19:41:10.000Z', '2026-11-29', 'meal', 'photo-logged', 'meal-logged', '2026-11-29T19:42:00.000Z'),
        ('ph://kept-chicken', '${"e".repeat(64)}', 'ffffffffffffffff', '2026-11-29T23:08:00.000Z', '2026-11-29', 'not_sent', NULL, NULL, '2026-11-29T23:53:24.000Z');
    `);

    const duplicatePick = await findLocalDuplicate(db as never, {
      assetId: "ph://logged-meal",
      sha256: "f".repeat(64),
      dhash: "0000000000000001",
      capturedAt: "2026-11-29T19:41:10.000Z",
      localDate: "2026-11-29",
      forceMeal: true,
    });
    expect(duplicatePick).toMatchObject({ kind: "duplicate", mealId: "meal-logged" });

    const analyzeNow = await findLocalDuplicate(db as never, {
      assetId: "ph://kept-chicken",
      sha256: "1".repeat(64),
      dhash: "ffffffffffffffff",
      capturedAt: "2026-11-29T23:08:00.000Z",
      localDate: "2026-11-29",
      forceMeal: true,
    });
    expect(analyzeNow).toBeNull();
  });

  it("lets Analyze Now retry a photo already marked not a meal", async () => {
    const db = createTestDb();
    db.raw.exec(`
      INSERT INTO local_media_assets (local_asset_id, content_sha256, perceptual_hash, captured_at, capture_date, scan_status, remote_photo_id, meal_id, updated_at)
      VALUES ('ph://protein-bar', '${"a".repeat(64)}', '0123456789abcdef', '2026-11-30T21:57:00.000Z', '2026-11-30', 'ignore', 'photo-bar', NULL, '2026-11-30T21:58:00.000Z');
    `);
    const blocked = await findLocalDuplicate(db as never, {
      assetId: "ph://protein-bar",
      sha256: "a".repeat(64),
      dhash: "0123456789abcdef",
      capturedAt: "2026-11-30T21:57:00.000Z",
      localDate: "2026-11-30",
    });
    expect(blocked).toMatchObject({ kind: "not_meal", reason: "same_asset_non_meal" });
    const analyzeNow = await findLocalDuplicate(db as never, {
      assetId: "ph://protein-bar",
      sha256: "a".repeat(64),
      dhash: "0123456789abcdef",
      capturedAt: "2026-11-30T21:57:00.000Z",
      localDate: "2026-11-30",
      forceMeal: true,
    });
    expect(analyzeNow).toBeNull();
  });
});

describe("per-day photo summary & audit enrichment", () => {
  it("counts only the selected local calendar date and formats <N> photos - <A> analyzed - <L> logged", async () => {
    const db = createTestDb();
    db.raw.exec(`
      INSERT INTO local_media_assets (local_asset_id, capture_date, verdict, scan_status, meal_id, updated_at) VALUES
        ('today-1', '2026-11-29', 'food', 'meal', 'meal-1', '2026-11-29T20:00:00Z'),
        ('today-2', '2026-11-29', 'food', 'meal', 'meal-2', '2026-11-29T20:30:00Z'),
        ('today-3', '2026-11-29', 'food', 'ignore', NULL, '2026-11-29T21:00:00Z'),
        ('today-4', '2026-11-29', 'food', 'duplicate', 'meal-1', '2026-11-29T21:15:00Z'),
        ('today-5', '2026-11-29', 'not_relevant', 'not_sent', NULL, '2026-11-29T22:00:00Z'),
        ('old-1',   '2026-10-05', 'food', 'meal', 'meal-old', '2026-10-05T20:00:00Z'),
        ('old-2',   '2026-09-02', 'food', 'queued', NULL, '2026-09-02T20:00:00Z');
    `);
    const today = await summarizeAuditDay(db as never, "2026-11-29");
    expect(today).toEqual({ checked: 5, lookLikeFood: 4, analyzed: 3, waiting: 0, logged: 2 });
    expect(formatDayPhotoSummary(today)).toBe("5 photos - 3 analyzed - 2 logged");
  });

  it("persists ai_at in saveAuditRow and enriches listAuditEntries with linked meal macros", async () => {
    const db = createTestDb();
    db.raw.exec(`
      INSERT INTO meals (id, local_date, name, eaten_at, calories_kcal, protein_g, carbs_g, fat_g, badge, photo_id)
      VALUES ('meal-chicken', '2026-11-29', 'Popcorn Chicken & Boba', '2026-11-29T23:08:00.000Z', 780, 38, 72, 34, 'ai', 'photo-chicken');
    `);
    await saveAuditRow(db as never, {
      id: "ph://chicken",
      capturedAtMs: Date.parse("2026-11-29T23:08:00.000Z"),
      captureDate: "2026-11-29",
      source: "library",
      verdict: "food",
      labels: [{ id: "tableware", confidence: 0.75 }],
      classifierId: "apple-vision",
      policyVersion: "2026-11-29",
      classifiedAt: "2026-11-29T23:53:24.620Z",
      aiState: "meal",
      classification: "meal",
      confidence: 0.92,
      estimate: { items: [{ name: "Popcorn chicken", kcal: 480 }, { name: "Boba tea", kcal: 300 }], reason: "Fried chicken and boba" },
      remotePhotoId: "photo-chicken",
      mealId: "meal-chicken",
      error: null,
    });

    const entries = await listAuditEntries(db as never, "2026-11-29", "all");
    expect(entries).toHaveLength(1);
    expect(entries[0]?.aiAt).toBeTruthy();
    expect(entries[0]?.aiState).toBe("meal");
    expect(entries[0]?.estimate).toMatchObject({
      name: "Popcorn Chicken & Boba",
      kcal: 780,
      protein_g: 38,
      carbs_g: 72,
      fat_g: 34,
    });
  });
});
