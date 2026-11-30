import { beforeEach, describe, expect, it } from "vitest";
import {
  clearDebugLogMemoryForTests,
  debugLog,
  getDebugLogWriteError,
  listDebug,
  subscribeDebugLog,
} from "./debugLog";

interface StoredRow {
  id: number;
  at: string;
  area: string;
  message: string;
  detail_json: string | null;
}

function makeDb(options: { missingTable?: boolean; failWrites?: string } = {}) {
  let tableExists = !options.missingTable;
  let seq = 0;
  const rows: StoredRow[] = [];
  return {
    rows,
    async execAsync(sql: string) {
      if (/CREATE TABLE IF NOT EXISTS debug_log/i.test(sql)) {
        tableExists = true;
      }
    },
    async runAsync(sql: string, ...params: unknown[]) {
      if (options.failWrites) throw new Error(options.failWrites);
      if (!tableExists) throw new Error("no such table: debug_log");
      if (/^INSERT INTO debug_log/i.test(sql.trim())) {
        seq += 1;
        rows.push({
          id: seq,
          at: String(params[0]),
          area: String(params[1]),
          message: String(params[2]),
          detail_json: params[3] == null ? null : String(params[3]),
        });
      }
    },
    async getAllAsync<T>(sql: string): Promise<T[]> {
      if (!tableExists) throw new Error("no such table: debug_log");
      if (/FROM debug_log/i.test(sql)) {
        return [...rows].sort((a, b) => b.id - a.id) as unknown as T[];
      }
      return [];
    },
  };
}

describe("debugLog", () => {
  beforeEach(() => {
    clearDebugLogMemoryForTests();
  });

  it("persists entries, notifies listeners, and lists newest first", async () => {
    const db = makeDb();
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

  it("auto-creates debug_log if missing on an older database", async () => {
    const db = makeDb({ missingTable: true });
    await debugLog(db as never, { area: "scan", message: "Recovered write" });
    const listed = await listDebug(db as never);
    expect(getDebugLogWriteError()).toBeNull();
    expect(db.rows).toHaveLength(1);
    expect(listed[0]?.message).toBe("Recovered write");
  });

  it("keeps entries in memory and surfaces the error when SQLite write fails", async () => {
    const db = makeDb({ failWrites: "database is locked" });
    await debugLog(db as never, { area: "sync", message: "Sync while locked" });
    expect(getDebugLogWriteError()).toBe("database is locked");
    const listed = await listDebug(db as never);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.message).toBe("Sync while locked");
  });
});
