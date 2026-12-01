import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { clearLocalDay, healthRecordsForLocalDate, localDaysBack, resetAndRebuildDay } from "./debugRebuildPlan";

describe("reset and rebuild", () => {
  it("clears one local calendar day and then scans and reimports", async () => {
    const phases: string[] = [];
    const result = await resetAndRebuildDay(
      "2026-11-30",
      {
        resetServer: async () => ({ meals: 2, photos: 4, workouts: 1 }),
        clearLocal: async () => undefined,
        scanDay: async () => ({ meals: 3, analysed: 5 }),
        reimportHealth: async () => ({ records: 2, workouts: 1 }),
        sync: async () => undefined,
      },
      (phase) => phases.push(phase),
    );
    expect(phases).toEqual(["resetting", "rescanning", "done"]);
    expect(result.scan.meals).toBe(3);
    await expect(resetAndRebuildDay("11/30/2026", { resetServer: async () => ({ meals: 0, photos: 0, workouts: 0 }), clearLocal: async () => undefined, scanDay: async () => ({ meals: 0, analysed: 0 }), reimportHealth: async () => ({ records: 0, workouts: 0 }), sync: async () => undefined })).rejects.toThrow(/day/);
  });

  it("deletes meals by local_date and debug rows by the local day window", async () => {
    const db = memoryDb();
    db.raw.exec(`
      INSERT INTO meals (id, local_date, eaten_at) VALUES
        ('today', '2026-11-30', '2026-12-01T03:00:00.000Z'),
        ('yesterday', '2026-11-29', '2026-11-30T07:30:00.000Z');
      INSERT INTO meal_items (id, meal_id) VALUES ('item-today', 'today'), ('item-yesterday', 'yesterday');
      INSERT INTO workouts (id, local_date) VALUES ('walk', '2026-11-30'), ('old', '2026-11-29');
      INSERT INTO local_media_assets (local_asset_id, capture_date, meal_id) VALUES
        ('photo-today', '2026-11-30', 'today'),
        ('photo-yesterday', '2026-11-29', 'yesterday');
      INSERT INTO sync_outbox (entity_type, entity_id) VALUES ('meal', 'today'), ('health_sync', 'keep');
      INSERT INTO photo_error_reports (id, capture_date) VALUES ('err', '2026-11-30');
      INSERT INTO debug_log (at) VALUES ('2026-11-30T08:30:00.000Z'), ('2026-11-29T20:00:00.000Z');
      INSERT INTO settings (key, value) VALUES ('photo_resume_at', '123');
    `);
    await clearLocalDay(db as never, "2026-11-30");
    expect(ids(db, "SELECT id FROM meals")).toEqual(["yesterday"]);
    expect(ids(db, "SELECT id FROM meal_items")).toEqual(["item-yesterday"]);
    expect(ids(db, "SELECT id FROM workouts")).toEqual(["old"]);
    expect(ids(db, "SELECT local_asset_id FROM local_media_assets")).toEqual(["photo-yesterday"]);
    expect(ids(db, "SELECT entity_id FROM sync_outbox")).toEqual(["keep"]);
    expect(ids(db, "SELECT id FROM photo_error_reports")).toEqual([]);
    const resume = db.raw.prepare("SELECT value FROM settings WHERE key = 'photo_resume_at'").get() as { value: string };
    expect(resume.value).toBe("");
  });

  it("keeps health rows for other local dates even when the UTC instant matches", () => {
    const records = [
      { local_date: "2026-11-30", start_time: "2026-12-01T03:00:00.000Z" },
      { local_date: "2026-11-29", start_time: "2026-11-30T07:30:00.000Z" },
    ];
    expect(healthRecordsForLocalDate(records, "2026-11-30")).toEqual([records[0]]);
    expect(localDaysBack("2026-11-30", "2026-11-30")).toBe(1);
    expect(localDaysBack("2026-11-28", "2026-11-30")).toBe(3);
  });
});

function ids(db: { raw: DatabaseSync }, sql: string): string[] {
  return db.raw.prepare(sql).all().map((row) => Object.values(row as object)[0] as string);
}

function memoryDb() {
  const raw = new DatabaseSync(":memory:");
  raw.exec(`
    CREATE TABLE meals (id TEXT PRIMARY KEY, local_date TEXT, eaten_at TEXT);
    CREATE TABLE meal_items (id TEXT PRIMARY KEY, meal_id TEXT);
    CREATE TABLE workouts (id TEXT PRIMARY KEY, local_date TEXT);
    CREATE TABLE local_media_assets (local_asset_id TEXT PRIMARY KEY, capture_date TEXT, meal_id TEXT);
    CREATE TABLE sync_outbox (entity_type TEXT, entity_id TEXT);
    CREATE TABLE photo_error_reports (id TEXT PRIMARY KEY, capture_date TEXT);
    CREATE TABLE debug_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT);
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
  `);
  return {
    raw,
    async runAsync(sql: string, ...params: unknown[]) {
      raw.prepare(sql).run(...(params as never[]));
    },
  };
}
