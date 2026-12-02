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
      remote_photo_id TEXT,
      thumb_uri TEXT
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
  it("returns the meal photographed within an hour on the same local date when the plate matches", async () => {
    const found = await findLoggedMealContext(database(), [
      { capturedAtMs: Date.parse("2026-11-26T19:12:00.000Z"), localDate: "2026-11-26", perceptualHash: "1".repeat(16) },
    ]);
    expect(found?.mealId).toBe("meal-a");
    expect(found?.photos.map((photo) => photo.assetId).sort()).toEqual(["eye", "top"]);
    const withoutEye = await findLoggedMealContext(database(), [
      { capturedAtMs: Date.parse("2026-11-26T19:12:00.000Z"), localDate: "2026-11-26", excludeAssetIds: ["eye"], perceptualHash: "2".repeat(16) },
    ]);
    expect(withoutEye?.mealId).toBe("meal-a");
    expect(withoutEye?.photos.map((photo) => photo.assetId)).toEqual(["top"]);
    const clockOnly = await findLoggedMealContext(database(), [
      { capturedAtMs: Date.parse("2026-11-26T19:12:00.000Z"), localDate: "2026-11-26" },
    ]);
    expect(clockOnly).toBeNull();
  });

  it("ignores a meal more than an hour away and still finds one on its own date", async () => {
    const db = database();
    const far = await findLoggedMealContext(db, [{
      capturedAtMs: Date.parse("2026-11-26T22:30:00.000Z"),
      localDate: "2026-11-26",
      perceptualHash: "3".repeat(16),
    }]);
    expect(far).toBeNull();
    const otherDay = await findLoggedMealContext(db, [{
      capturedAtMs: Date.parse("2026-11-25T19:20:00.000Z"),
      localDate: "2026-11-25",
      perceptualHash: "4".repeat(16),
    }]);
    expect(otherDay?.mealId).toBe("meal-c");
  });

  it("matches the 7:22 PM and 7:27 PM photos in either order on 2026-11-29 when they look alike", async () => {
    const db = database();
    const early = "2026-11-30T03:22:00.000Z";
    const late = "2026-11-30T03:27:00.000Z";
    const earlyHash = "5555555555555555";
    const lateHash = "5555555555555554";
    const insert = `INSERT INTO local_media_assets
       (local_asset_id, uri, content_sha256, perceptual_hash, captured_at, capture_date, scan_status, meal_id, remote_photo_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;
    await db.runAsync(insert, "p722", "file://722.jpg", "e".repeat(64), earlyHash, early, "2026-11-29", "meal", "izakaya", "photo-722");
    const sevenTwentySeven = await findLoggedMealContext(db, [
      { capturedAtMs: Date.parse(late), localDate: "2026-11-29", excludeAssetIds: ["p727"], perceptualHash: lateHash },
    ]);
    expect(sevenTwentySeven?.mealId).toBe("izakaya");
    expect(sevenTwentySeven?.photos.map((photo) => photo.assetId)).toEqual(["p722"]);

    await db.runAsync("UPDATE local_media_assets SET scan_status = 'excluded', meal_id = NULL WHERE local_asset_id = ?", "p722");
    await db.runAsync(insert, "p727", "file://727.jpg", "f".repeat(64), lateHash, late, "2026-11-29", "meal", "izakaya", "photo-727");
    const sevenTwentyTwo = await findLoggedMealContext(db, [
      { capturedAtMs: Date.parse(early), localDate: "2026-11-29", excludeAssetIds: ["p722"], perceptualHash: earlyHash },
    ]);
    expect(sevenTwentyTwo?.mealId).toBe("izakaya");
    expect(sevenTwentyTwo?.photos.map((photo) => photo.assetId)).toEqual(["p727"]);
    const excluded = await findLoggedMealContext(db, [{
      capturedAtMs: Date.parse(late),
      localDate: "2026-11-29",
      perceptualHash: lateHash,
    }]);
    expect(excluded?.photos.map((photo) => photo.assetId)).toEqual(["p727"]);
  });

  it("does not resend the salad as context for a later wrap", async () => {
    const db = database();
    await db.runAsync(
      `INSERT INTO local_media_assets
         (local_asset_id, uri, content_sha256, perceptual_hash, captured_at, capture_date, scan_status, meal_id, remote_photo_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      "salad",
      "file://salad.jpg",
      "a".repeat(64),
      "0000000000000000",
      "2026-12-01T20:17:16.243Z",
      "2026-12-01",
      "meal",
      "01a23341-4b9c-74f0-9985-0fe50671b8f9",
      "photo-salad",
    );
    const wrap = await findLoggedMealContext(db, [{
      capturedAtMs: Date.parse("2026-12-01T20:23:37.074Z"),
      localDate: "2026-12-01",
      perceptualHash: "ffffffffffffffff",
    }]);
    expect(wrap).toBeNull();
  });
});
