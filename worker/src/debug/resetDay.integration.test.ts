import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../app";
import { issueSession } from "../auth/sessions";
import { createTestDb } from "../test/d1";

const SESSION_SECRET = "reset-day-session-secret-with-enough-entropy";
const NOW = new Date("2026-11-30T20:00:00.000Z");

let database: D1Database;
const app = createApp({ fetch: () => Promise.resolve(new Response("unexpected", { status: 500 })), now: () => NOW });

beforeEach(() => {
  database = createTestDb();
});

describe("POST /api/debug/reset-day", () => {
  it("requires a signed-in account and a local date", async () => {
    expect((await request("POST", "/api/debug/reset-day", "", { local_date: "2026-11-30" })).status).toBe(401);
    const token = await signIn("alice");
    expect((await request("POST", "/api/debug/reset-day", token, { local_date: "11/30/2026" })).status).toBe(400);
  });

  it("hard-deletes that local day only, including hashes that would block a rescan", async () => {
    const alice = await signIn("alice");
    const bob = await signIn("bob");
    await insertDay("alice", "2026-11-30", "meal-today", "photo-today", "a".repeat(64));
    await insertDay("alice", "2026-11-29", "meal-yesterday", "photo-yesterday", "b".repeat(64));
    await insertDay("bob", "2026-11-30", "meal-bob", "photo-bob", "c".repeat(64));
    await database
      .prepare(
        `INSERT INTO photo_exclusions (user_id, photo_id, content_sha256, reason, created_at)
         VALUES ('alice', 'photo-today', ?, 'not_meal', ?)`,
      )
      .bind("a".repeat(64), NOW.toISOString())
      .run();

    const response = await request("POST", "/api/debug/reset-day", alice, { local_date: "2026-11-30" });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.meals).toBe(1);
    expect(body.photos).toBe(1);
    expect(body.workouts).toBe(1);

    expect(await count("meals", "alice", "2026-11-30")).toBe(0);
    expect(await count("photos", "alice", "2026-11-30")).toBe(0);
    expect(await count("health_records", "alice", "2026-11-30")).toBe(0);
    expect(await count("meals", "alice", "2026-11-29")).toBe(1);
    expect(await count("photos", "alice", "2026-11-29")).toBe(1);
    expect(await count("meals", "bob", "2026-11-30")).toBe(1);
    const exclusion = await database.prepare("SELECT photo_id FROM photo_exclusions WHERE user_id = 'alice'").first();
    expect(exclusion).toBeNull();
    void bob;
  });
});

async function insertDay(userId: string, localDate: string, mealId: string, photoId: string, hash: string): Promise<void> {
  const stamp = NOW.toISOString();
  await database
    .prepare(
      `INSERT INTO photos (
         id, user_id, content_sha256, captured_at, local_date, timezone, source, status, is_meal, google_status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 'America/Los_Angeles', 'device_library', 'analyzed_meal', 1, 'none', ?, ?)`,
    )
    .bind(photoId, userId, hash, stamp, localDate, stamp, stamp)
    .run();
  await database
    .prepare(
      `INSERT INTO meals (
         id, user_id, photo_id, name, meal_type, eaten_at, local_date, timezone,
         calories_kcal, protein_g, carbs_g, fat_g, is_ai_estimate, is_user_edited, created_at, updated_at
       ) VALUES (?, ?, ?, 'Dinner', 'dinner', ?, ?, 'America/Los_Angeles', 100, 1, 1, 1, 1, 0, ?, ?)`,
    )
    .bind(mealId, userId, photoId, stamp, localDate, stamp, stamp)
    .run();
  await database
    .prepare(
      `INSERT INTO meal_items (
         id, meal_id, user_id, sort_order, name, quantity, unit, calories_kcal, protein_g, carbs_g, fat_g,
         is_user_edited, created_at, updated_at
       ) VALUES (?, ?, ?, 0, 'Rice', 1, 'serving', 100, 1, 1, 1, 0, ?, ?)`,
    )
    .bind(`${mealId}-item`, mealId, userId, stamp, stamp)
    .run();
  await database
    .prepare(`INSERT INTO meal_photos (meal_id, photo_id, sort_order, created_at) VALUES (?, ?, 0, ?)`)
    .bind(mealId, photoId, stamp)
    .run();
  await database
    .prepare(
      `INSERT INTO health_records (
         id, user_id, platform, record_type, source_record_id, start_time, end_time, local_date, timezone,
         value_num, unit, created_at, updated_at
       ) VALUES (?, ?, 'healthkit', 'workout', ?, ?, ?, ?, 'America/Los_Angeles', 20, 'min', ?, ?)`,
    )
    .bind(`${mealId}-workout`, userId, `${mealId}-src`, stamp, stamp, localDate, stamp, stamp)
    .run();
}

async function count(table: "meals" | "photos" | "health_records", userId: string, localDate: string): Promise<number> {
  const row = await database
    .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ? AND local_date = ?`)
    .bind(userId, localDate)
    .first<{ n: number }>();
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
