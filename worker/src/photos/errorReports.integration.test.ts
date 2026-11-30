import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../app";
import { deleteAccount } from "../account/delete";
import { issueSession } from "../auth/sessions";
import { createTestDb } from "../test/d1";

const SESSION_SECRET = "error-report-session-secret-with-enough-entropy";
const NOW = new Date("2026-11-30T20:00:00.000Z");

let database: D1Database;
const app = createApp({ fetch: () => Promise.resolve(new Response("unexpected", { status: 500 })), now: () => NOW });

beforeEach(() => {
  database = createTestDb();
});

describe("POST /api/photos/error-reports", () => {
  it("requires a signed-in account", async () => {
    const response = await request("POST", "/api/photos/error-reports", "", reportBody());
    expect(response.status).toBe(401);
  });

  it("stores a report, updates the same id, and keeps another account out", async () => {
    const alice = await signIn("alice");
    const created = await request("POST", "/api/photos/error-reports", alice, reportBody());
    expect(created.status).toBe(201);
    await expect(created.json()).resolves.toEqual({ id: reportBody().id, saved: true });

    const row = await database
      .prepare(
        `SELECT user_id, local_asset_id, photo_id, capture_date, expected_category, expected_label,
                expected_calories_kcal, expected_protein_g, expected_carbs_g, expected_fat_g
         FROM photo_error_reports WHERE id = ?`,
      )
      .bind(reportBody().id)
      .first<{
        user_id: string;
        capture_date: string;
        expected_category: string;
        expected_label: string;
        expected_calories_kcal: number | null;
        photo_id: string | null;
      }>();
    expect(row).toMatchObject({
      user_id: "alice",
      capture_date: "2026-11-29",
      expected_category: "meal",
      expected_label: "protein bar",
      expected_calories_kcal: 210,
      photo_id: null,
    });

    const again = await request("POST", "/api/photos/error-reports", alice, {
      ...reportBody(),
      expected_label: "unopened protein bar",
      expected_calories_kcal: 200,
    });
    expect(again.status).toBe(200);
    const count = await database.prepare("SELECT COUNT(*) AS n FROM photo_error_reports").first<{ n: number }>();
    expect(count?.n).toBe(1);
    const updated = await database
      .prepare("SELECT expected_label, expected_calories_kcal FROM photo_error_reports WHERE id = ?")
      .bind(reportBody().id)
      .first<{ expected_label: string; expected_calories_kcal: number }>();
    expect(updated).toEqual({ expected_label: "unopened protein bar", expected_calories_kcal: 200 });

    const bob = await signIn("bob");
    const stolen = await request("POST", "/api/photos/error-reports", bob, reportBody());
    expect(stolen.status).toBe(409);
    const stillAlice = await database.prepare("SELECT user_id FROM photo_error_reports WHERE id = ?").bind(reportBody().id).first<{ user_id: string }>();
    expect(stillAlice?.user_id).toBe("alice");
  });

  it("rejects a category the phone did not offer", async () => {
    const alice = await signIn("alice");
    const response = await request("POST", "/api/photos/error-reports", alice, { ...reportBody(), expected_category: "snack" });
    expect(response.status).toBe(400);
  });

  it("deletes reports with the account", async () => {
    const alice = await signIn("alice");
    expect((await request("POST", "/api/photos/error-reports", alice, reportBody())).status).toBe(201);
    await deleteAccount(database, "alice", NOW);
    const count = await database.prepare("SELECT COUNT(*) AS n FROM photo_error_reports").first<{ n: number }>();
    expect(count?.n).toBe(0);
  });
});

function reportBody() {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    local_asset_id: "ph://bar/L0/001",
    photo_id: null,
    capture_date: "2026-11-29",
    expected_category: "meal",
    expected_label: "protein bar",
    expected_calories_kcal: 210,
    expected_protein_g: 20,
    expected_carbs_g: 24,
    expected_fat_g: 8,
    created_at: "2026-11-30T04:15:00.000Z",
  };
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
