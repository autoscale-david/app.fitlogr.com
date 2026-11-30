import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import {
  clearDebugLogMemoryForTests,
  debugLog,
  ensureDebugLogTable,
  getDebugLogWriteError,
  listDebug,
  subscribeDebugLog,
} from "./debugLog";

function makeRealSqliteAdapter() {
  const raw = new DatabaseSync(":memory:");
  return {
    raw,
    async execAsync(sql: string) {
      raw.exec(sql);
    },
    async runAsync(sql: string, ...params: unknown[]) {
      const stmt = raw.prepare(sql);
      return stmt.run(...(params as (string | number | null | Uint8Array)[]));
    },
    async getAllAsync<T>(sql: string, ...params: unknown[]): Promise<T[]> {
      const stmt = raw.prepare(sql);
      return stmt.all(...(params as (string | number | null | Uint8Array)[])) as T[];
    },
    async getFirstAsync<T>(sql: string, ...params: unknown[]): Promise<T | null> {
      const stmt = raw.prepare(sql);
      const row = stmt.get(...(params as (string | number | null | Uint8Array)[])) as T | undefined;
      return row ?? null;
    },
  };
}

function makeFailingDb(failWrites: string) {
  return {
    async execAsync() {},
    async runAsync() {
      throw new Error(failWrites);
    },
    async getAllAsync<T>(): Promise<T[]> {
      return [];
    },
  };
}

describe("debugLog", () => {
  beforeEach(() => {
    clearDebugLogMemoryForTests();
  });

  it("persists entries, notifies listeners, and lists newest first", async () => {
    const db = makeRealSqliteAdapter();
    await ensureDebugLogTable(db as never);
    let notifications = 0;
    const unsub = subscribeDebugLog(() => {
      notifications += 1;
    });
    try {
      await debugLog(db as never, { area: "scan", message: "First event", detail: { step: 1 } });
      await debugLog(db as never, { area: "health", message: "Second event", detail: { records: 4 } });
      const listed = await listDebug(db as never);
      expect(notifications).toBe(2);
      expect(getDebugLogWriteError()).toBeNull();
      expect(listed.map((e) => e.message)).toEqual(["Second event", "First event"]);
      expect(listed[0]?.area).toBe("health");
      expect(listed[0]?.detail).toBe('{"records":4}');
    } finally {
      unsub();
    }
  });

  it("auto-creates debug_log if missing on a fresh database", async () => {
    const db = makeRealSqliteAdapter();
    await debugLog(db as never, { area: "scan", message: "Recovered write" });
    const listed = await listDebug(db as never);
    expect(getDebugLogWriteError()).toBeNull();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.message).toBe("Recovered write");
  });

  it("migrates legacy debug_log table (missing area & detail_json, with tag NOT NULL) without losing rows", async () => {
    const db = makeRealSqliteAdapter();
    // Exact legacy schema from commit a4c80c4 that caused `table debug_log has no column named area`.
    db.raw.exec(`
      CREATE TABLE debug_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        tag TEXT NOT NULL,
        message TEXT NOT NULL
      );
      INSERT INTO debug_log (at, tag, message) VALUES ('2026-11-28T06:12:00.000Z', 'scan', 'Legacy scan row');
    `);

    await debugLog(db as never, { area: "health", message: "New health row", detail: { count: 3 } });
    expect(getDebugLogWriteError()).toBeNull();

    const listed = await listDebug(db as never);
    expect(listed.map((e) => e.message)).toEqual(["New health row", "Legacy scan row"]);
    expect(listed[0]?.area).toBe("health");
    expect(listed[0]?.detail).toBe('{"count":3}');
    expect(listed[1]?.area).toBe("scan");
  });

  it("migrates legacy debug_log table missing only area column via ALTER TABLE", async () => {
    const db = makeRealSqliteAdapter();
    db.raw.exec(`
      CREATE TABLE debug_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        message TEXT NOT NULL
      );
      INSERT INTO debug_log (at, message) VALUES ('2026-11-28T07:00:00.000Z', 'Old row');
    `);

    await ensureDebugLogTable(db as never);
    await debugLog(db as never, { area: "photo", message: "After alter" });
    expect(getDebugLogWriteError()).toBeNull();
    const listed = await listDebug(db as never);
    expect(listed.map((e) => e.message)).toEqual(["After alter", "Old row"]);
    expect(listed[1]?.area).toBe("scan");
  });

  it("keeps entries in memory and surfaces the error when SQLite write fails", async () => {
    const db = makeFailingDb("database is locked");
    await debugLog(db as never, { area: "sync", message: "Sync while locked" });
    expect(getDebugLogWriteError()).toBe("database is locked");
    const listed = await listDebug(db as never);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.message).toBe("Sync while locked");
  });
});
