import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { SQLiteDatabase } from "expo-sqlite";
import type { PhotoErrorReportRequest } from "@fitlogr/shared";
import { listPhotoErrorReports, savePhotoErrorReport, shouldQueue } from "./errorReports";

function database(): { db: SQLiteDatabase; raw: DatabaseSync } {
  const raw = new DatabaseSync(":memory:");
  raw.exec(`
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
  const db = {
    async execAsync(sql: string) {
      raw.exec(sql);
    },
    async runAsync(sql: string, ...params: unknown[]) {
      raw.prepare(sql).run(...(params as (string | number | null | Uint8Array)[]));
    },
    async getAllAsync<T>(sql: string, ...params: unknown[]): Promise<T[]> {
      return raw.prepare(sql).all(...(params as (string | number | null | Uint8Array)[])) as T[];
    },
    async getFirstAsync<T>(sql: string, ...params: unknown[]): Promise<T | null> {
      const row = raw.prepare(sql).get(...(params as (string | number | null | Uint8Array)[])) as T | undefined;
      return row ?? null;
    },
  } as unknown as SQLiteDatabase;
  return { db, raw };
}

const input = {
  localAssetId: "ph://bar/L0/001",
  remotePhotoId: null,
  captureDate: "2026-11-29",
  expectedCategory: "meal" as const,
  expectedLabel: "protein bar",
  expectedCaloriesKcal: 210,
  expectedProteinG: 20,
  expectedCarbsG: null,
  expectedFatG: 8,
};

describe("savePhotoErrorReport", () => {
  it("keeps the local row when the phone is offline and queues one retry", async () => {
    const { db, raw } = database();
    const saved = await savePhotoErrorReport(db, input, {
      id: "11111111-1111-4111-8111-111111111111",
      now: new Date("2026-11-30T07:30:00.000Z"),
      send: async () => {
        throw Object.assign(new Error("offline"), { name: "OfflineError" });
      },
    });
    expect(saved.captureDate).toBe("2026-11-29");
    const listed = await listPhotoErrorReports(db, "2026-11-29");
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ expectedLabel: "protein bar", expectedCarbsG: null, captureDate: "2026-11-29" });
    expect(raw.prepare("SELECT COUNT(*) AS n FROM sync_outbox").get()).toEqual({ n: 1 });
    const queued = raw.prepare("SELECT method, path, payload_json FROM sync_outbox").get() as {
      method: string;
      path: string;
      payload_json: string;
    };
    expect(queued.method).toBe("POST");
    expect(queued.path).toBe("/photos/error-reports");
    const body = JSON.parse(queued.payload_json) as PhotoErrorReportRequest;
    expect(body.capture_date).toBe("2026-11-29");
    expect(body.id).toBe(saved.id);
  });

  it("does not queue a report the server rejected, and still keeps the local row", async () => {
    const { db, raw } = database();
    await savePhotoErrorReport(db, input, {
      id: "22222222-2222-4222-8222-222222222222",
      now: new Date("2026-11-30T07:30:00.000Z"),
      send: async () => {
        throw Object.assign(new Error("bad"), { name: "ApiError", status: 400 });
      },
    });
    expect(await listPhotoErrorReports(db, "2026-11-29")).toHaveLength(1);
    expect(raw.prepare("SELECT COUNT(*) AS n FROM sync_outbox").get()).toEqual({ n: 0 });
  });

  it("leaves the outbox empty after a successful send", async () => {
    const { db, raw } = database();
    let sentBody: PhotoErrorReportRequest | null = null;
    await savePhotoErrorReport(db, input, {
      id: "33333333-3333-4333-8333-333333333333",
      now: new Date("2026-11-30T07:30:00.000Z"),
      send: async (body) => {
        sentBody = body;
      },
    });
    expect(sentBody?.expected_category).toBe("meal");
    expect(raw.prepare("SELECT COUNT(*) AS n FROM sync_outbox").get()).toEqual({ n: 0 });
    expect(shouldQueue(Object.assign(new Error("down"), { status: 503 }))).toBe(true);
    expect(shouldQueue(Object.assign(new Error("no"), { status: 422 }))).toBe(false);
  });
});
