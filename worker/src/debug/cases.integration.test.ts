import { DEBUG_CASE_LIMITS, debugCaseReference } from "@fitlogr/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../app";
import { deleteAccount } from "../account/delete";
import { issueSession } from "../auth/sessions";
import { createTestDb } from "../test/d1";

const SESSION_SECRET = "debug-case-session-secret-with-enough-entropy";
const NOW = new Date("2026-11-30T20:00:00.000Z");
const JPEG = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9);

let database: D1Database;
const app = createApp({ fetch: () => Promise.resolve(new Response("unexpected", { status: 500 })), now: () => NOW });

beforeEach(() => {
  database = createTestDb();
});

describe("debug cases", () => {
  it("requires a signed-in account", async () => {
    expect((await request("POST", "/api/debug/cases", "", caseBody())).status).toBe(401);
    expect((await request("GET", "/api/debug/cases", "")).status).toBe(401);
    expect((await request("GET", "/api/debug/cases/abc1234567", "")).status).toBe(401);
    expect((await request("DELETE", "/api/debug/cases/abc1234567", "")).status).toBe(401);
  });

  it("creates a case, stores one JPEG, and serves the bytes back", async () => {
    const alice = await signIn("alice");
    const createdResponse = await request("POST", "/api/debug/cases", alice, caseBody());
    expect(createdResponse.status).toBe(201);
    const created = (await createdResponse.json()) as { case_id: string; reference: string; expires_at: string };
    expect(created.case_id).toMatch(/^[a-f0-9]{10}$/);
    expect(created.reference).toBe(debugCaseReference("alice@example.com", "2026-11-29", created.case_id));
    expect(created.expires_at).toBe(new Date(NOW.getTime() + DEBUG_CASE_LIMITS.ttlMs).toISOString());

    const photoResponse = await request("POST", `/api/debug/cases/${created.case_id}/photos`, alice, {
      asset_id: "ph://lunch/L0/001",
      photo_id: null,
      filename: "lunch.jpg",
      sort_order: 0,
      metadata: { status: "pending" },
      image_base64: Buffer.from(JPEG).toString("base64"),
    });
    expect(photoResponse.status).toBe(201);
    const photo = (await photoResponse.json()) as { id: string; byte_size: number };
    expect(photo.byte_size).toBe(JPEG.byteLength);

    const fetched = await request("GET", `/api/debug/cases/${created.case_id}`, alice);
    expect(fetched.status).toBe(200);
    const body = (await fetched.json()) as {
      reference: string;
      local_date: string;
      scope: string;
      photo_count: number;
      payload: { kind?: string };
      photos: { id: string; asset_id: string; byte_size: number; image_base64?: string }[];
    };
    expect(body.reference).toBe(created.reference);
    expect(body.local_date).toBe("2026-11-29");
    expect(body.scope).toBe("day");
    expect(body.photo_count).toBe(1);
    expect(body.payload.kind).toBe("fitlogr.debug.day");
    expect(body.photos).toEqual([
      expect.objectContaining({ id: photo.id, asset_id: "ph://lunch/L0/001", byte_size: JPEG.byteLength }),
    ]);
    expect(body.photos[0]?.image_base64).toBeUndefined();

    const jpeg = await request("GET", `/api/debug/cases/${created.case_id}/photos/${photo.id}`, alice);
    expect(jpeg.status).toBe(200);
    expect(jpeg.headers.get("content-type")).toContain("image/jpeg");
    expect([...new Uint8Array(await jpeg.arrayBuffer())]).toEqual([...JPEG]);

    const listed = await request("GET", "/api/debug/cases", alice);
    const listBody = (await listed.json()) as { cases: { case_id: string }[] };
    expect(listBody.cases.map((item) => item.case_id)).toEqual([created.case_id]);

    const bob = await signIn("bob");
    expect((await request("GET", `/api/debug/cases/${created.case_id}`, bob)).status).toBe(404);
    expect((await request("GET", `/api/debug/cases/${created.case_id}/photos/${photo.id}`, bob)).status).toBe(404);
    expect((await request("POST", `/api/debug/cases/${created.case_id}/photos`, bob, {
      image_base64: Buffer.from(JPEG).toString("base64"),
    })).status).toBe(404);
    expect((await request("DELETE", `/api/debug/cases/${created.case_id}`, bob)).status).toBe(404);
    expect((await request("GET", "/api/debug/cases", bob)).status).toBe(200);
    await expect((await request("GET", "/api/debug/cases", bob)).json()).resolves.toEqual({ cases: [] });

    expect((await request("DELETE", `/api/debug/cases/${created.case_id}`, alice)).status).toBe(200);
    expect((await request("GET", `/api/debug/cases/${created.case_id}`, alice)).status).toBe(404);
    expect(await count("debug_cases")).toBe(0);
    expect(await count("debug_case_photos")).toBe(0);
  });

  it("purges expired cases on the next write", async () => {
    const alice = await signIn("alice");
    await database
      .prepare(
        `INSERT INTO debug_cases (
           id, user_id, user_email, local_date, scope, reference, payload_json, photo_count, created_at, expires_at
         ) VALUES (?, 'alice', 'alice@example.com', '2026-11-01', 'day', ?, '{}', 1, ?, ?)`,
      )
      .bind("aaaaaaaaaa", "alice@example.com:2026-11-01:aaaaaaaaaa", "2020-01-01T00:00:00.000Z", "2020-01-15T00:00:00.000Z")
      .run();
    await database
      .prepare(
        `INSERT INTO debug_case_photos (
           id, case_id, user_id, sort_order, asset_id, photo_id, filename, content_type, byte_size, metadata_json, image_base64
         ) VALUES ('11111111-1111-4111-8111-111111111111', 'aaaaaaaaaa', 'alice', 0, 'old', NULL, 'old.jpg', 'image/jpeg', 4, NULL, ?)`,
      )
      .bind(Buffer.from(JPEG).toString("base64"))
      .run();
    expect((await request("POST", "/api/debug/cases", alice, caseBody())).status).toBe(201);
    const expired = await database.prepare(`SELECT id FROM debug_cases WHERE id = 'aaaaaaaaaa'`).first<{ id: string }>();
    expect(expired).toBeNull();
    const expiredPhoto = await database
      .prepare(`SELECT id FROM debug_case_photos WHERE case_id = 'aaaaaaaaaa'`)
      .first<{ id: string }>();
    expect(expiredPhoto).toBeNull();
    expect(await count("debug_cases")).toBe(1);
  });

  it("deletes debug cases with the account", async () => {
    const alice = await signIn("alice");
    const created = (await (await request("POST", "/api/debug/cases", alice, caseBody())).json()) as { case_id: string };
    expect((await request("POST", `/api/debug/cases/${created.case_id}/photos`, alice, {
      image_base64: Buffer.from(JPEG).toString("base64"),
    })).status).toBe(201);
    await deleteAccount(database, "alice", NOW);
    expect(await count("debug_cases")).toBe(0);
    expect(await count("debug_case_photos")).toBe(0);
  });

  it("rejects a photo that is too large and truncates an oversized log", async () => {
    const alice = await signIn("alice");
    const created = (await (await request("POST", "/api/debug/cases", alice, caseBody())).json()) as { case_id: string };
    const huge = Buffer.alloc(DEBUG_CASE_LIMITS.photoMaxBytes + 1, 7);
    huge[0] = 0xff;
    huge[1] = 0xd8;
    const tooBig = await request("POST", `/api/debug/cases/${created.case_id}/photos`, alice, {
      image_base64: huge.toString("base64"),
    });
    expect(tooBig.status).toBe(413);
    expect(await count("debug_case_photos")).toBe(0);

    const truncated = await request("POST", "/api/debug/cases", alice, {
      local_date: "2026-11-29",
      scope: "global",
      payload: { keep: "yes", logs: "x".repeat(DEBUG_CASE_LIMITS.payloadMaxChars + 50_000) },
    });
    expect(truncated.status).toBe(201);
    const stored = await database.prepare(`SELECT payload_json FROM debug_cases WHERE scope = 'global'`).first<{ payload_json: string }>();
    expect(stored?.payload_json.length).toBeLessThanOrEqual(DEBUG_CASE_LIMITS.payloadMaxChars);
    expect(stored?.payload_json).toContain("\"truncated\":true");
    expect(stored?.payload_json).toContain("\"keep\":\"yes\"");
  });
});

function caseBody() {
  return {
    local_date: "2026-11-29",
    scope: "day",
    payload: { kind: "fitlogr.debug.day", local_date: "2026-11-29" },
  };
}

async function count(table: "debug_cases" | "debug_case_photos"): Promise<number> {
  const row = await database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>();
  return Number(row?.n ?? 0);
}

async function signIn(userId: string): Promise<string> {
  const stamp = NOW.toISOString();
  await database
    .prepare("INSERT INTO users (id, google_sub, email, display_name, avatar_url, created_at, updated_at) VALUES (?, ?, ?, 'Test', NULL, ?, ?)")
    .bind(userId, `sub-${userId}`, `${userId}@example.com`, stamp, stamp)
    .run();
  await database
    .prepare("INSERT INTO user_devices (id, user_id, platform, last_seen_at, created_at) VALUES (?, ?, 'ios', ?, ?)")
    .bind(`device-${userId}`, userId, stamp, stamp)
    .run();
  const session = await issueSession(database, { userId, deviceId: `device-${userId}`, sessionSecret: SESSION_SECRET, now: NOW });
  return session.accessToken;
}

function request(method: string, path: string, token: string, body?: unknown) {
  return app.request(
    `https://fitlogr.com${path}`,
    {
      method,
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    {
      DB: database,
      ENVIRONMENT: "test",
      GOOGLE_OAUTH_CLIENT_ID: "test-client",
      GOOGLE_OAUTH_CLIENT_SECRET: "test-secret",
      TOKEN_ENCRYPTION_KEY: btoa("0123456789abcdef0123456789abcdef"),
      SESSION_SECRET,
      APP_URL: "https://fitlogr.com",
    },
  );
}
