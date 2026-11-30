import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { SQLiteDatabase } from "expo-sqlite";
import { findLoggedMealContext } from "./group";

function database(): SQLiteDatabase {
  const raw = new DatabaseSync(":memory:");
  raw.exec(`
    CREATE TABLE local_media_assets (
      local_asset_id TEXT PRIMARY KEY,
      uri TEXT,
      content_sha256 TEXT,
      perceptual_hash TEXT,
      captured_at TEXT,
      capture_date TEXT,
      scan_status TEXT,
      meal_id TEXT,
      remote_photo_id TEXT
    );
  `);
  const insert = raw.prepare(
    `INSERT INTO local_media_assets
       (local_asset_id, uri, content_sha256, perceptual_hash, captured_at, capture_date, scan_status, meal_id, remote_photo_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  insert.run("eye", "file://eye.jpg", "a".repeat(64), "1".repeat(16), "2026-11-26T19:00:00.000Z", "2026-11-26", "meal", "meal-a", "photo-eye");
  insert.run("top", "file://top.jpg", "b".repeat(64), "2".repeat(16), "2026-11-26T19:08:00.000Z", "2026-11-26", "meal", "meal-a", "photo-top");
  insert.run("snack", "file://snack.jpg", "c".repeat(64), "3".repeat(16), "2026-11-26T21:00:00.000Z", "2026-11-26", "meal", "meal-b", "photo-snack");
  insert.run("other-day", "file://other.jpg", "d".repeat(64), "4".repeat(16), "2026-11-25T19:05:00.000Z", "2026-11-25", "meal", "meal-c", "photo-other");
  return {
    execAsync: async (sql: string) => {
      raw.exec(sql);
    },
    runAsync: async (sql: string, ...params: unknown[]) => raw.prepare(sql).run(...(params as never[])),
    getAllAsync: async <T>(sql: string, ...params: unknown[]) => raw.prepare(sql).all(...(params as never[])) as T[],
    getFirstAsync: async <T>(sql: string, ...params: unknown[]) => (raw.prepare(sql).get(...(params as never[])) as T | undefined) ?? null,
  };
}

describe("findLoggedMealContext", () => {
  it("returns the meal photographed within an hour on the same local date", async () => {
    const found = await findLoggedMealContext(database(), [
      { capturedAtMs: Date.parse("2026-11-26T19:12:00.000Z"), localDate: "2026-11-26" },
    ]);
    expect(found?.mealId).toBe("meal-a");
    expect(found?.photos.map((photo) => photo.assetId).sort()).toEqual(["eye", "top"]);
    const withoutEye = await findLoggedMealContext(database(), [
      { capturedAtMs: Date.parse("2026-11-26T19:12:00.000Z"), localDate: "2026-11-26", excludeAssetIds: ["eye"] },
    ]);
    expect(withoutEye?.mealId).toBe("meal-a");
    expect(withoutEye?.photos.map((photo) => photo.assetId)).toEqual(["top"]);
  });

  it("ignores a meal more than an hour away and still finds one on its own date", async () => {
    const db = database();
    const far = await findLoggedMealContext(db, [{ capturedAtMs: Date.parse("2026-11-26T22:30:00.000Z"), localDate: "2026-11-26" }]);
    expect(far).toBeNull();
    const otherDay = await findLoggedMealContext(db, [{ capturedAtMs: Date.parse("2026-11-25T19:20:00.000Z"), localDate: "2026-11-25" }]);
    expect(otherDay?.mealId).toBe("meal-c");
  });
});
