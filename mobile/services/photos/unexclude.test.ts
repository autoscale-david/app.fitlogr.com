import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { SQLiteDatabase } from "expo-sqlite";
import { findLocalDuplicate } from "./dedup";
import { clearLocalPhotoExclusion } from "./unexclude";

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
      last_error TEXT,
      updated_at TEXT
    );
    CREATE TABLE meals (
      id TEXT PRIMARY KEY,
      local_date TEXT,
      eaten_at TEXT,
      photo_id TEXT
    );
    CREATE TABLE sync_outbox (
      id TEXT PRIMARY KEY,
      entity_type TEXT,
      entity_id TEXT,
      method TEXT,
      path TEXT,
      payload_json TEXT,
      retry_count INTEGER,
      created_at TEXT
    );
  `);
  raw.prepare(
    `INSERT INTO local_media_assets
       (local_asset_id, uri, content_sha256, perceptual_hash, captured_at, capture_date, scan_status, meal_id, remote_photo_id, last_error, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'excluded', NULL, ?, ?, ?)`,
  ).run(
    "library-722",
    "file://722.jpg",
    "a".repeat(64),
    "1".repeat(16),
    "2026-11-30T03:22:00.000Z",
    "2026-11-29",
    "photo-722",
    "That photo was marked not a meal.",
    "2026-11-30T06:21:00.000Z",
  );
  raw.prepare(
    `INSERT INTO sync_outbox (id, entity_type, entity_id, method, path, payload_json, retry_count, created_at)
     VALUES ('out-1', 'photo', 'photo-722', 'POST', '/photos/photo-722/exclude', '{"reason":"not_meal"}', 0, '2026-11-30T06:21:00.000Z')`,
  ).run();
  return {
    execAsync: async (sql: string) => {
      raw.exec(sql);
    },
    runAsync: async (sql: string, ...params: unknown[]) => raw.prepare(sql).run(...(params as never[])),
    getAllAsync: async <T>(sql: string, ...params: unknown[]) => raw.prepare(sql).all(...(params as never[])) as T[],
    getFirstAsync: async <T>(sql: string, ...params: unknown[]) => (raw.prepare(sql).get(...(params as never[])) as T | undefined) ?? null,
  };
}

describe("clearLocalPhotoExclusion", () => {
  it("resets an excluded photo and drops the pending exclude so it can be analyzed again", async () => {
    const db = database();
    const blocked = await findLocalDuplicate(db, {
      assetId: "library-722",
      sha256: "a".repeat(64),
      dhash: "1".repeat(16),
      capturedAt: "2026-11-30T03:22:00.000Z",
      localDate: "2026-11-29",
    });
    expect(blocked?.message).toBe("That photo was marked not a meal.");

    const remoteId = await clearLocalPhotoExclusion(db, "library-722");
    expect(remoteId).toBe("photo-722");
    const row = await db.getFirstAsync<{ scan_status: string; last_error: string | null }>(
      "SELECT scan_status, last_error FROM local_media_assets WHERE local_asset_id = ?",
      "library-722",
    );
    expect(row).toEqual({ scan_status: "pending", last_error: null });
    const pending = await db.getFirstAsync<{ n: number }>(
      "SELECT COUNT(*) AS n FROM sync_outbox WHERE entity_type = 'photo' AND entity_id = ?",
      "photo-722",
    );
    expect(pending?.n).toBe(0);
    const open = await findLocalDuplicate(db, {
      assetId: "library-722",
      sha256: "a".repeat(64),
      dhash: "1".repeat(16),
      capturedAt: "2026-11-30T03:22:00.000Z",
      localDate: "2026-11-29",
      forceMeal: true,
    });
    expect(open).toBeNull();
  });
});
