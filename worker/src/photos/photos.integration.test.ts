import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PHOTO_LIMITS, totalsFromVisionItems } from "@fitlogr/shared";
import { GOOGLE_SCOPES } from "../config";
import { bytesToBase64Url, encodeUtf8, jsonToBase64Url, sha256Base64Url, sha256Hex } from "../encoding";
import { createApp } from "../app";
import { clearJwksCache } from "../services/google";
import { createTestDb } from "../test/d1";

const CLIENT_ID = "test-client-id.apps.googleusercontent.com";
const CLIENT_SECRET = "test-client-secret";
const REDIRECT = "fitlogr://auth/callback";
const MEAL = {
  classification: "meal",
  is_meal: true,
  confidence: 0.93,
  meal_name: "Chicken rice bowl",
  suggested_meal_type: "lunch",
  notes: null,
  total_calories: 9999,
  items: [
    { name: "Chicken", quantity: 1, unit: "breast", estimated_grams: 150, calories_kcal: 100.4, protein_g: 20.2, carbs_g: 0, fat_g: 3.3, confidence: 0.8 },
    { name: "Rice", quantity: 1, unit: "cup", estimated_grams: 180, calories_kcal: 50.25, protein_g: 10.1, carbs_g: 5.1, fat_g: 1.2, confidence: 0.7 },
  ],
};

const SALAD_LABEL = {
  classification: "meal",
  is_meal: true,
  confidence: 0.95,
  meal_name: "Greek Salad",
  suggested_meal_type: "lunch",
  notes: null,
  reason: "The photo shows a prepared meal consisting of a bowl of Greek salad.",
  burn_kcal: null,
  items: [
    { name: "Greens and tomatoes", quantity: 1, unit: "bowl", estimated_grams: 70, calories_kcal: 36, protein_g: 1.5, carbs_g: 4, fat_g: 0.3, confidence: 0.8 },
    { name: "Feta", quantity: 1, unit: "serving", estimated_grams: 45, calories_kcal: 115, protein_g: 6.4, carbs_g: 1.8, fat_g: 9.6, confidence: 0.8 },
    { name: "Olives", quantity: 5, unit: "piece", estimated_grams: 25, calories_kcal: 35, protein_g: 0.3, carbs_g: 1.5, fat_g: 3.2, confidence: 0.8 },
    { name: "Pepperoncini", quantity: 1, unit: "piece", estimated_grams: 10, calories_kcal: 7, protein_g: 0.2, carbs_g: 1, fat_g: 0.1, confidence: 0.8 },
    { name: "Olive-oil dressing", quantity: 1, unit: "tbsp", estimated_grams: 14, calories_kcal: 126, protein_g: 0, carbs_g: 0, fat_g: 14, confidence: 0.8 },
  ],
};

const WRAP_LABEL = {
  classification: "meal",
  is_meal: true,
  confidence: 0.9,
  meal_name: "Chicken Gyro Wrap",
  suggested_meal_type: "lunch",
  notes: null,
  reason: "One chicken wrap on a plate.",
  burn_kcal: null,
  items: [
    { name: "Chicken Gyro Wrap", quantity: 1, unit: "wrap", estimated_grams: 350, calories_kcal: 486, protein_g: 41, carbs_g: 43, fat_g: 15, confidence: 0.85 },
  ],
};

let privateKey: CryptoKey;
let publicJwk: JsonWebKey;
let database: D1Database;
let pending: { nonce: string; sub: string; email: string; name: string; refreshToken: string } | null = null;
let refreshMode: "ok" | "revoked" = "ok";
let mediaMode: "ok" | "missing" | "quota" = "ok";
let visionMode: "meal" | "not_meal" | "workout" | "ignore" | "bad_json" | "priced_ignore" | "salad" | "wrap" = "meal";
let groupMode: "same" | "split" | "mixed" | "extra" | "unrelated" = "same";
let lastVisionPrompt = "";
let lastVisionImages = 0;
let burstLimit: string | undefined;
let openRouterCalls = 0;
let uploadCalls = 0;
let batchCalls = 0;

const app = createApp({ fetch: mockFetch, now: () => new Date() });

beforeAll(async () => {
  const keys = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  privateKey = keys.privateKey;
  publicJwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  publicJwk.kid = "test-key";
  publicJwk.alg = "RS256";
  publicJwk.use = "sig";
});

beforeEach(() => {
  database = createTestDb();
  pending = null;
  refreshMode = "ok";
  mediaMode = "ok";
  visionMode = "meal";
  groupMode = "same";
  lastVisionPrompt = "";
  lastVisionImages = 0;
  burstLimit = undefined;
  openRouterCalls = 0;
  uploadCalls = 0;
  batchCalls = 0;
  clearJwksCache();
});

describe("meal photo analysis", () => {
  it("rejects an exact hash and a near-duplicate dHash before calling the model again", async () => {
    const user = await signIn("hash");
    await consent(user.access_token);
    const first = await analyze(user.access_token, jpeg(1), "0000000000000000");
    expect(first.status).toBe(201);
    const created = await first.json();
    expect(created.outcome).toBe("meal");
    expect(created.meal.calories_kcal).toBe(totalsFromVisionItems(MEAL.items).calories_kcal);
    expect(created.meal.calories_kcal).toBe(150.7);
    expect(created.meal.protein_g).toBe(30.3);
    expect(created.meal.is_user_edited).toBe(false);
    expect(created.meal.is_ai_estimate).toBe(true);
    expect(created.meal.photo_id).toBe(created.photo.id);
    expect(created.meal.photo_ids).toEqual([created.photo.id]);
    expect(created.meal.photo_url).toBeNull();
    expect(created.photo.google_media_item_id).toBeTruthy();
    expect(created.meal).not.toHaveProperty("total_calories");

    const hashes = await post(
      "/api/photos/check-hashes",
      {
        items: [
          { content_sha256: await sha256HexBytes(jpeg(1)), perceptual_hash: "0000000000000000" },
          { content_sha256: await sha256HexBytes(jpeg(2)), perceptual_hash: "00000000000000ff", captured_at: "2026-11-23T19:31:00.000Z" },
          { content_sha256: "e".repeat(64), perceptual_hash: "0f0f0f0f0f0f0f0f", captured_at: "2026-11-23T19:31:00.000Z" },
        ],
      },
      user.access_token,
    );
    expect(hashes.status).toBe(200);
    const hashBody = await hashes.json();
    expect(hashBody.results.map((result: { status: string }) => result.status)).toEqual(["duplicate", "near_duplicate", "new"]);

    const again = await analyze(user.access_token, jpeg(1), "0000000000000000");
    expect(again.status).toBe(200);
    expect((await again.json()).outcome).toBe("duplicate");
    const near = await analyze(user.access_token, jpeg(2), "00000000000000ff");
    expect(near.status).toBe(200);
    expect((await near.json()).outcome).toBe("duplicate");
    expect(openRouterCalls).toBe(1);
    expect(uploadCalls).toBe(1);
  });

  it("logs the fallback model, recalculates totals, and stores no image bytes", async () => {
    const user = await signIn("fallback");
    await consent(user.access_token);
    visionMode = "bad_json";
    const response = await analyze(user.access_token, jpeg(3), "aaaaaaaaaaaaaaaa");
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.meal.calories_kcal).toBe(150.7);
    expect(body.meal.items).toHaveLength(2);

    const requests = await database
      .prepare("SELECT model, fallback_used, status, prompt_tokens, completion_tokens, estimated_cost_usd FROM ai_requests WHERE user_id = ? ORDER BY model")
      .bind(user.userId)
      .all<{ model: string; fallback_used: number; status: string; prompt_tokens: number; estimated_cost_usd: number }>();
    expect(requests.results.map((row) => [row.model, row.fallback_used, row.status])).toEqual([
      ["google/gemini-2.5-flash-lite", 0, "schema_error"],
      ["openai/gpt-4o-mini", 1, "ok"],
    ]);
    expect(requests.results.every((row) => row.prompt_tokens > 0 && row.estimated_cost_usd > 0)).toBe(true);

    const stored = JSON.stringify(
      (await database.prepare("SELECT * FROM photos").all()).results,
    );
    expect(stored).not.toContain(btoa(String.fromCharCode(...jpeg(3))));
    expect(stored).toContain(body.photo.google_media_item_id);
    const album = await database.prepare("SELECT album_title FROM user_google_photos WHERE user_id = ?").bind(user.userId).first<{ album_title: string }>();
    expect(album?.album_title).toBe("fitlogr");
    expect(batchCalls).toBe(1);
  });

  it("records a non-meal without uploading it", async () => {
    const user = await signIn("nonmeal");
    await consent(user.access_token);
    visionMode = "not_meal";
    const response = await analyze(user.access_token, jpeg(4), "bbbbbbbbbbbbbbbb");
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.outcome).toBe("not_meal");
    expect(body.meal).toBeNull();
    expect(body.photo.google_media_item_id).toBeNull();
    expect(uploadCalls).toBe(0);
    const row = await database.prepare("SELECT status, google_status, ai_classification FROM photos WHERE id = ?").bind(body.photo.id).first<{ status: string; google_status: string; ai_classification: string }>();
    expect(row).toEqual({ status: "analyzed_non_meal", google_status: "none", ai_classification: "ignore" });
    expect(body.classification).toBe("ignore");
    expect(body.outcome).toBe("not_meal");
    const meals = await database.prepare("SELECT COUNT(*) AS n FROM meals").first<{ n: number }>();
    expect(meals?.n).toBe(0);

    const repeat = await analyze(user.access_token, jpeg(4), "bbbbbbbbbbbbbbbb");
    expect((await repeat.json()).outcome).toBe("not_meal");
    expect(openRouterCalls).toBe(1);
  });

  it("replaces a not-a-meal photo when Analyze Now forces a new estimate", async () => {
    const user = await signIn("proteinbar");
    await consent(user.access_token);
    visionMode = "not_meal";
    const image = jpeg(51);
    const hash = "9999999999999999";
    const first = await analyze(user.access_token, image, hash, { upload_to_google_photos: false });
    expect(first.status).toBe(200);
    const saved = await first.json();
    expect(saved.outcome).toBe("not_meal");
    expect(saved.classification).toBe("ignore");
    expect(lastVisionPrompt).toContain("protein bar");
    expect(lastVisionPrompt).toContain("shopping carts");
    expect(lastVisionPrompt).not.toContain("unopened retail");
    expect(lastVisionPrompt).not.toContain("The person asked to analyze this photo again");
    expect(openRouterCalls).toBe(1);

    visionMode = "priced_ignore";
    const forced = await analyze(user.access_token, image, hash, {
      upload_to_google_photos: false,
      force_meal: true,
      client_photo_id: "client-retry-photo-id",
    });
    expect(forced.status).toBe(201);
    const again = await forced.json();
    expect(again.outcome).toBe("meal");
    expect(again.classification).toBe("meal");
    expect(again.photo.id).toBe(saved.photo.id);
    expect(again.meal.photo_id).toBe(saved.photo.id);
    expect(again.meal.name).toBe("Pumpkin pie protein bar");
    expect(again.meal.calories_kcal).toBe(190);
    expect(again.meal.protein_g).toBe(20);
    expect(lastVisionPrompt).toContain("The person asked to analyze this photo again");
    expect(lastVisionPrompt).toContain("even when the case is borderline");
    const photos = await database.prepare("SELECT COUNT(*) AS n FROM photos WHERE user_id = ?").bind(user.userId).first<{ n: number }>();
    expect(photos?.n).toBe(1);
    const row = await database
      .prepare("SELECT status, is_meal, ai_classification FROM photos WHERE id = ?")
      .bind(saved.photo.id)
      .first<{ status: string; is_meal: number; ai_classification: string }>();
    expect(row).toEqual({ status: "analyzed_meal", is_meal: 1, ai_classification: "meal" });
    const meals = await database.prepare("SELECT COUNT(*) AS n FROM meals WHERE user_id = ? AND deleted_at IS NULL").bind(user.userId).first<{ n: number }>();
    expect(meals?.n).toBe(1);
    expect(openRouterCalls).toBe(2);
  });

  it("keeps a single row when Analyze Now still finds no food", async () => {
    const user = await signIn("stillignore");
    await consent(user.access_token);
    visionMode = "not_meal";
    const image = jpeg(61);
    const first = await analyze(user.access_token, image, "aaaaaaaaaaaaaaaa", { upload_to_google_photos: false });
    const saved = await first.json();
    const forced = await analyze(user.access_token, image, "aaaaaaaaaaaaaaaa", { upload_to_google_photos: false, force_meal: true });
    expect(forced.status).toBe(200);
    const body = await forced.json();
    expect(body.outcome).toBe("not_meal");
    expect(body.meal).toBeNull();
    expect(body.photo.id).toBe(saved.photo.id);
    const photos = await database.prepare("SELECT COUNT(*) AS n FROM photos WHERE user_id = ?").bind(user.userId).first<{ n: number }>();
    expect(photos?.n).toBe(1);
    expect(openRouterCalls).toBe(2);
  });

  it("updates a not-a-meal photo that is sent again inside a group", async () => {
    const user = await signIn("bargroup");
    await consent(user.access_token);
    visionMode = "not_meal";
    const bar = jpeg(62);
    const skipped = await analyze(user.access_token, bar, "bbbbbbbbbbbbbbbb", {
      upload_to_google_photos: false,
      captured_at: "2026-11-30T21:57:00.000Z",
      local_date: "2026-11-30",
    });
    const skippedBody = await skipped.json();
    expect(skippedBody.outcome).toBe("not_meal");
    visionMode = "meal";
    const mealImage = jpeg(63);
    const created = await analyze(user.access_token, mealImage, "cccccccccccccccc", {
      upload_to_google_photos: false,
      captured_at: "2026-11-30T21:20:00.000Z",
      local_date: "2026-11-30",
    });
    const meal = await created.json();
    expect(meal.outcome).toBe("meal");
    groupMode = "same";
    const response = await analyzeGroup(
      user.access_token,
      [
        { image: mealImage, dhash: "cccccccccccccccc", capturedAt: "2026-11-30T21:20:00.000Z", localDate: "2026-11-30", role: "context" },
        { image: bar, dhash: "bbbbbbbbbbbbbbbb", capturedAt: "2026-11-30T21:57:00.000Z", localDate: "2026-11-30", role: "new", forceMeal: true },
      ],
      meal.meal.id,
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.outcome).toBe("meal");
    expect(body.meal.id).toBe(meal.meal.id);
    expect(lastVisionPrompt).toContain("The person asked to analyze this photo again");
    expect(lastVisionPrompt).toContain("protein bar");
    const photos = await database.prepare("SELECT COUNT(*) AS n FROM photos WHERE user_id = ?").bind(user.userId).first<{ n: number }>();
    expect(photos?.n).toBe(2);
    const barRow = await database.prepare("SELECT status FROM photos WHERE id = ?").bind(skippedBody.photo.id).first<{ status: string }>();
    expect(barRow?.status).toBe("analyzed_meal");
    const links = await database.prepare("SELECT COUNT(*) AS n FROM meal_photos WHERE meal_id = ?").bind(meal.meal.id).first<{ n: number }>();
    expect(links?.n).toBe(2);
  });

  it("returns a fresh display URL, a missing photo, and a revoked Google grant", async () => {
    const user = await signIn("url");
    await consent(user.access_token);
    const created = await (await analyze(user.access_token, jpeg(5), "cccccccccccccccc")).json();
    const fresh = await get(`/api/photos/${created.photo.id}/url`, user.access_token);
    expect(fresh.status).toBe(200);
    const freshBody = await fresh.json();
    expect(freshBody.status).toBe("ok");
    expect(freshBody.url).toContain("=w1080-h1080");
    expect(freshBody.expires_at).toBeTruthy();

    mediaMode = "missing";
    const missing = await get(`/api/photos/${created.photo.id}/url`, user.access_token);
    expect(missing.status).toBe(200);
    expect((await missing.json()).status).toBe("missing");
    const missingRow = await database.prepare("SELECT google_status FROM photos WHERE id = ?").bind(created.photo.id).first<{ google_status: string }>();
    expect(missingRow?.google_status).toBe("missing");

    mediaMode = "ok";
    await database.prepare("UPDATE user_oauth_tokens SET access_token_expires_at = ? WHERE user_id = ?").bind("2000-01-01T00:00:00.000Z", user.userId).run();
    refreshMode = "revoked";
    const revoked = await get(`/api/photos/${created.photo.id}/url`, user.access_token);
    expect(revoked.status).toBe(403);
    expect((await revoked.json()).error.code).toBe("google_reconnect_required");
  });

  it("saves the meal when Google access is already revoked and keeps users isolated", async () => {
    const owner = await signIn("owner");
    const other = await signIn("other");
    await consent(owner.access_token);
    await database.prepare("UPDATE user_oauth_tokens SET access_token_expires_at = ? WHERE user_id = ?").bind("2000-01-01T00:00:00.000Z", owner.userId).run();
    refreshMode = "revoked";
    const response = await analyze(owner.access_token, jpeg(6), "dddddddddddddddd");
    expect(response.status).toBe(201);
    const saved = await response.json();
    expect(saved.google_reconnect_required).toBe(true);
    expect(saved.photo.google_status).toBe("failed");
    expect(saved.meal.photo_id).toBe(saved.photo.id);
    expect(uploadCalls).toBe(0);
    const meal = await database.prepare("SELECT name, calories_kcal, is_user_edited FROM meals WHERE user_id = ?").bind(owner.userId).first<{ name: string; calories_kcal: number; is_user_edited: number }>();
    expect(meal).toMatchObject({ name: "Chicken rice bowl", calories_kcal: 150.7, is_user_edited: 0 });
    const photo = await database.prepare("SELECT id, google_media_item_id FROM photos WHERE user_id = ?").bind(owner.userId).first<{ id: string; google_media_item_id: string | null }>();
    expect(photo?.google_media_item_id).toBeNull();

    expect((await get(`/api/photos/${photo!.id}/url`, other.access_token)).status).toBe(404);
    expect((await post(`/api/photos/${photo!.id}/exclude`, {}, other.access_token)).status).toBe(404);
    const otherHashes = await post(
      "/api/photos/check-hashes",
      { items: [{ content_sha256: await sha256HexBytes(jpeg(6)), perceptual_hash: "dddddddddddddddd" }] },
      other.access_token,
    );
    expect((await otherHashes.json()).results[0].status).toBe("new");

    refreshMode = "ok";
    // Still revoked: the retry asks for a reconnect instead of uploading.
    expect((await googleUpload(owner.access_token, photo!.id, jpeg(6))).status).toBe(403);
    // Reconnecting Google (a new sign-in) marks the grant active again.
    await database.prepare("UPDATE user_oauth_tokens SET status = 'active' WHERE user_id = ?").bind(owner.userId).run();
    // After reconnecting, the phone re-sends the same JPEG and the photo lands in the album.
    expect((await googleUpload(other.access_token, photo!.id, jpeg(6))).status).toBe(404);
    expect((await googleUpload(owner.access_token, photo!.id, jpeg(7))).status).toBe(400);
    const retried = await googleUpload(owner.access_token, photo!.id, jpeg(6));
    expect(retried.status).toBe(200);
    expect((await retried.json()).google_status).toBe("uploaded");
    expect(uploadCalls).toBe(1);
    expect((await googleUpload(owner.access_token, photo!.id, jpeg(6))).status).toBe(409);

    const excluded = await post(`/api/photos/${photo!.id}/exclude`, { reason: "not_meal" }, owner.access_token);
    expect(excluded.status).toBe(200);
    const after = await database.prepare("SELECT status FROM photos WHERE id = ?").bind(photo!.id).first<{ status: string }>();
    expect(after?.status).toBe("excluded");
    const deleted = await database.prepare("SELECT deleted_at FROM meals WHERE user_id = ?").bind(owner.userId).first<{ deleted_at: string | null }>();
    expect(deleted?.deleted_at).toBeTruthy();
    const summary = await database
      .prepare("SELECT meal_count, calories_in_kcal FROM daily_summaries WHERE user_id = ?")
      .bind(owner.userId)
      .first<{ meal_count: number; calories_in_kcal: number }>();
    expect(summary).toMatchObject({ meal_count: 0, calories_in_kcal: 0 });

    const replay = await post(
      "/api/photos/check-hashes",
      { items: [{ content_sha256: await sha256HexBytes(jpeg(6)) }] },
      owner.access_token,
    );
    expect((await replay.json()).results[0].status).toBe("excluded");
  });

  it("skips Google Photos when the phone opts out, and still uploads when the flag is absent", async () => {
    const user = await signIn("optout");
    await consent(user.access_token);
    const optedOut = await analyze(user.access_token, jpeg(8), "00000000000000ff", { upload_to_google_photos: false });
    expect(optedOut.status).toBe(201);
    const saved = await optedOut.json();
    expect(saved.outcome).toBe("meal");
    expect(saved.photo.google_media_item_id).toBeNull();
    expect(saved.photo.google_status).toBe("none");
    expect(saved.google_reconnect_required).toBeUndefined();
    expect(uploadCalls).toBe(0);
    const album = await database.prepare("SELECT COUNT(*) AS n FROM user_google_photos WHERE user_id = ?").bind(user.userId).first<{ n: number }>();
    expect(album?.n).toBe(0);

    const legacy = await analyze(user.access_token, jpeg(9), "ffffffffffffffff");
    expect(legacy.status).toBe(201);
    expect((await legacy.json()).photo.google_status).toBe("uploaded");
    expect(uploadCalls).toBe(1);
  });

  it("does not upload when the phone asks but the token has no Photos scope", async () => {
    const user = await signIn("scoped");
    await consent(user.access_token);
    await database.prepare("UPDATE user_oauth_tokens SET scopes = ? WHERE user_id = ?").bind("openid email profile", user.userId).run();
    const skipped = await analyze(user.access_token, jpeg(10), "aaaaaaaaaaaaaaaa", { upload_to_google_photos: true });
    expect(skipped.status).toBe(201);
    const body = await skipped.json();
    expect(body.outcome).toBe("meal");
    expect(body.photo.google_status).toBe("none");
    expect(body.google_reconnect_required).toBeUndefined();
    expect(uploadCalls).toBe(0);
  });

  it("stores a workout and an ignore without logging them as meals", async () => {
    const user = await signIn("classes");
    await consent(user.access_token);
    visionMode = "workout";
    const workout = await analyze(user.access_token, jpeg(11), "0101010101010101", {
      on_device_verdict: "workout",
      on_device_labels: [{ id: "exercise_machine", confidence: 0.42 }],
    });
    expect(workout.status).toBe(200);
    const workoutBody = await workout.json();
    expect(workoutBody.outcome).toBe("not_meal");
    expect(workoutBody.classification).toBe("workout");
    expect(workoutBody.meal).toBeNull();
    expect(workoutBody.estimate).toMatchObject({ kind: "workout", kcal: 420, confidence: 0.88 });
    const workoutRow = await database
      .prepare("SELECT status, ai_classification, ai_estimate_json, device_verdict, device_labels_json FROM photos WHERE id = ?")
      .bind(workoutBody.photo.id)
      .first<{ status: string; ai_classification: string; ai_estimate_json: string; device_verdict: string; device_labels_json: string }>();
    expect(workoutRow?.status).toBe("analyzed_non_meal");
    expect(workoutRow?.ai_classification).toBe("workout");
    expect(JSON.parse(workoutRow?.ai_estimate_json ?? "{}").kcal).toBe(420);
    expect(workoutRow?.device_verdict).toBe("workout");
    expect(JSON.parse(workoutRow?.device_labels_json ?? "[]")).toEqual([{ id: "exercise_machine", confidence: 0.42 }]);
    const meals = await database.prepare("SELECT COUNT(*) AS n FROM meals WHERE user_id = ?").bind(user.userId).first<{ n: number }>();
    expect(meals?.n).toBe(0);

    visionMode = "ignore";
    const ignored = await analyze(user.access_token, jpeg(12), "1010101010101010");
    expect(ignored.status).toBe(200);
    const ignoredBody = await ignored.json();
    expect(ignoredBody.outcome).toBe("not_meal");
    expect(ignoredBody.classification).toBe("ignore");
    expect(ignoredBody.estimate).toMatchObject({ kind: "ignore", kcal: 0 });
    const ignoredRow = await database.prepare("SELECT ai_classification FROM photos WHERE id = ?").bind(ignoredBody.photo.id).first<{ ai_classification: string }>();
    expect(ignoredRow?.ai_classification).toBe("ignore");
  });

  it("uses VISION_BURST_LIMIT when it is set", async () => {
    const user = await signIn("burstenv");
    await consent(user.access_token);
    burstLimit = "1";
    const first = await analyze(user.access_token, jpeg(13), "2222222222222222");
    expect(first.status).toBe(201);
    const second = await analyze(user.access_token, jpeg(14), "3333333333333333");
    expect(second.status).toBe(429);
    expect(second.headers.get("retry-after")).toBeTruthy();
  });

  it("requires consent and enforces the daily analysis limit", async () => {
    const user = await signIn("limit");
    const blocked = await analyze(user.access_token, jpeg(7), "eeeeeeeeeeeeeeee");
    expect(blocked.status).toBe(403);
    expect((await blocked.json()).error.code).toBe("AI_CONSENT_REQUIRED");
    expect(openRouterCalls).toBe(0);

    await consent(user.access_token);
    const now = new Date().toISOString();
    for (let index = 0; index < PHOTO_LIMITS.burstVision; index += 1) {
      await database
        .prepare(
          `INSERT INTO ai_requests (id, user_id, request_type, model, fallback_used, latency_ms, status, created_at)
           VALUES (?, ?, 'meal_vision', 'google/gemini-2.5-flash-lite', 0, 1, 'ok', ?)`,
        )
        .bind(`ai-limit-${index}`, user.userId, now)
        .run();
    }
    const limited = await analyze(user.access_token, jpeg(7), "eeeeeeeeeeeeeeee");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
    expect(openRouterCalls).toBe(0);
  });

  it("estimates two angles as one meal and keeps a single image request working", async () => {
    const user = await signIn("group");
    await consent(user.access_token);
    groupMode = "same";
    const first = jpeg(21);
    const second = jpeg(22);
    const response = await analyzeGroup(user.access_token, [
      { image: first, dhash: "aaaaaaaaaaaaaaaa", capturedAt: "2026-11-23T19:30:00.000Z" },
      { image: second, dhash: "bbbbbbbbbbbbbbbb", capturedAt: "2026-11-23T19:42:00.000Z" },
    ]);
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(lastVisionImages).toBe(2);
    expect(lastVisionPrompt).toContain("Deduplicate dishes");
    expect(lastVisionPrompt).toContain("same_meal");
    expect(body.same_meal).toBe(true);
    expect(body.meals).toHaveLength(1);
    expect(body.meal.photo_ids).toHaveLength(2);
    expect(body.meal.photo_id).toBe(body.meal.photo_ids[0]);
    expect(body.meal.photo_url).toBeNull();
    expect(body.meal.items.map((item: { name: string }) => item.name)).toEqual(["Edamame", "Karaage", "Agedashi tofu"]);
    const links = await database.prepare("SELECT photo_id FROM meal_photos WHERE meal_id = ? ORDER BY sort_order").bind(body.meal.id).all<{ photo_id: string }>();
    expect(links.results.map((row) => row.photo_id)).toEqual(body.meal.photo_ids);
    expect(openRouterCalls).toBe(1);

    const single = await analyze(user.access_token, jpeg(23), "cccccccccccccccc");
    expect(single.status).toBe(201);
    expect(lastVisionImages).toBe(1);
    expect(lastVisionPrompt).toContain("You classify one photo");
  });

  it("logs separate meals when the model says the photos are not the same meal", async () => {
    const user = await signIn("split");
    await consent(user.access_token);
    groupMode = "split";
    const response = await analyzeGroup(user.access_token, [
      { image: jpeg(24), dhash: "dddddddddddddddd", capturedAt: "2026-11-23T19:30:00.000Z" },
      { image: jpeg(25), dhash: "eeeeeeeeeeeeeeee", capturedAt: "2026-11-23T20:10:00.000Z" },
    ]);
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.same_meal).toBe(false);
    expect(body.meals).toHaveLength(2);
    expect(body.meals.map((meal: { name: string }) => meal.name).sort()).toEqual(["Lunch", "Snack"]);
    const meals = await database.prepare("SELECT COUNT(*) AS n FROM meals WHERE user_id = ? AND deleted_at IS NULL").bind(user.userId).first<{ n: number }>();
    expect(meals?.n).toBe(2);
  });

  it("attaches a later photo without replacing a meal the person already edited", async () => {
    const user = await signIn("edited");
    await consent(user.access_token);
    const created = await (await analyze(user.access_token, jpeg(26), "1111111111111111")).json();
    const patched = await app.request(
      `https://fitlogr.com/api/meals/${created.meal.id}`,
      {
        method: "PATCH",
        headers: { authorization: `Bearer ${user.access_token}`, "content-type": "application/json" },
        body: JSON.stringify({
          name: "My izakaya",
          items: [{ name: "Edamame", calories_kcal: 120, protein_g: 10, carbs_g: 8, fat_g: 5 }],
        }),
      },
      env(),
    );
    expect(patched.status).toBe(200);
    groupMode = "same";
    const response = await analyzeGroup(
      user.access_token,
      [
        { image: jpeg(26), dhash: "1111111111111111", capturedAt: "2026-11-23T19:30:00.000Z", role: "context" },
        { image: jpeg(27), dhash: "2222222222222222", capturedAt: "2026-11-23T19:48:00.000Z", role: "new" },
      ],
      created.meal.id,
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.meal.id).toBe(created.meal.id);
    expect(body.meal.name).toBe("My izakaya");
    expect(body.meal.calories_kcal).toBe(120);
    expect(body.meal.is_user_edited).toBe(true);
    expect(body.meal.photo_ids).toHaveLength(2);
    expect(body.meal.photo_id).toBe(created.photo.id);
    expect(body.meal.items.map((item: { name: string }) => item.name)).toEqual(["Edamame"]);
  });

  it("clears a photo exclusion and lets Analyze Now estimate that JPEG again", async () => {
    const user = await signIn("unexclude");
    await consent(user.access_token);
    const image = jpeg(31);
    const hash = "4444444444444444";
    const first = await analyze(user.access_token, image, hash, { upload_to_google_photos: false });
    expect(first.status).toBe(201);
    const saved = await first.json();
    const excluded = await post(`/api/photos/${saved.photo.id}/exclude`, { reason: "not_meal" }, user.access_token);
    expect(excluded.status).toBe(200);
    const exclusion = await database
      .prepare("SELECT reason, content_sha256 FROM photo_exclusions WHERE photo_id = ?")
      .bind(saved.photo.id)
      .first<{ reason: string; content_sha256: string }>();
    expect(exclusion?.reason).toBe("not_meal");
    expect(exclusion?.content_sha256).toBe(await sha256HexBytes(image));
    const blocked = await post("/api/photos/check-hashes", { items: [{ content_sha256: await sha256HexBytes(image) }] }, user.access_token);
    expect((await blocked.json()).results[0].status).toBe("excluded");

    const stuck = await analyze(user.access_token, image, hash, { upload_to_google_photos: false });
    expect(stuck.status).toBe(200);
    expect((await stuck.json()).outcome).toBe("duplicate");
    const still = await database.prepare("SELECT status FROM photos WHERE id = ?").bind(saved.photo.id).first<{ status: string }>();
    expect(still?.status).toBe("excluded");

    const forced = await analyze(user.access_token, image, hash, { upload_to_google_photos: false, force_meal: true });
    expect(forced.status).toBe(201);
    const again = await forced.json();
    expect(again.outcome).toBe("meal");
    expect(again.photo.id).not.toBe(saved.photo.id);
    const clearedRows = await database.prepare("SELECT COUNT(*) AS n FROM photo_exclusions WHERE user_id = ?").bind(user.userId).first<{ n: number }>();
    expect(clearedRows?.n).toBe(0);
    const oldPhoto = await database.prepare("SELECT COUNT(*) AS n FROM photos WHERE id = ?").bind(saved.photo.id).first<{ n: number }>();
    expect(oldPhoto?.n).toBe(0);
    const live = await database.prepare("SELECT COUNT(*) AS n FROM meals WHERE user_id = ? AND deleted_at IS NULL").bind(user.userId).first<{ n: number }>();
    expect(live?.n).toBe(1);

    expect((await post(`/api/photos/${again.photo.id}/exclude`, { reason: "not_meal" }, user.access_token)).status).toBe(200);
    const removed = await del(`/api/photos/${again.photo.id}/exclude`, user.access_token);
    expect(removed.status).toBe(200);
    expect((await removed.json()).status).toBe("cleared");
    const none = await database.prepare("SELECT COUNT(*) AS n FROM photo_exclusions WHERE user_id = ?").bind(user.userId).first<{ n: number }>();
    expect(none?.n).toBe(0);
    const open = await post("/api/photos/check-hashes", { items: [{ content_sha256: await sha256HexBytes(image) }] }, user.access_token);
    expect((await open.json()).results[0].status).toBe("new");
    const restored = await analyze(user.access_token, image, hash, { upload_to_google_photos: false, force_meal: true });
    expect(restored.status).toBe(201);
    expect((await restored.json()).outcome).toBe("meal");
  });

  it("merges the second manual analyze into the first meal for both 7:22 and 7:27 orders", async () => {
    const early = "2026-11-30T03:22:00.000Z";
    const late = "2026-11-30T03:27:00.000Z";
    await expectMergedOrder("order-early", jpeg(41), "5555555555555555", early, jpeg(42), "6666666666666666", late);
    await expectMergedOrder("order-late", jpeg(43), "7777777777777777", late, jpeg(44), "8888888888888888", early);
  });

  it("splits a six-photo hour into related angles and unrelated foods", async () => {
    const user = await signIn("mixedsix");
    await consent(user.access_token);
    groupMode = "mixed";
    const stamps = ["19:00", "19:04", "19:08", "19:12", "19:16", "19:20"];
    const hashes = ["0000000000000000", "ffffffffffffffff", "0f0f0f0f0f0f0f0f", "f0f0f0f0f0f0f0f0", "aaaaaaaaaaaaaaaa", "5555555555555555"];
    const response = await analyzeGroup(
      user.access_token,
      stamps.map((clock, index) => ({
        image: jpeg(51 + index),
        dhash: hashes[index] ?? "0000000000000000",
        capturedAt: `2026-11-29T${clock}:00.000Z`,
        localDate: "2026-11-29",
      })),
    );
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(lastVisionImages).toBe(6);
    expect(lastVisionPrompt).toContain("Do not combine unrelated foods");
    expect(lastVisionPrompt).not.toContain("shared table spread");
    expect(lastVisionPrompt).toContain("primarily people");
    expect(body.same_meal).toBe(false);
    expect(body.meals).toHaveLength(4);
    const meals = await database
      .prepare("SELECT id, name, calories_kcal FROM meals WHERE user_id = ? AND deleted_at IS NULL ORDER BY eaten_at")
      .bind(user.userId)
      .all<{ id: string; name: string; calories_kcal: number }>();
    expect(meals.results.map((meal) => meal.name)).toEqual(["Ramen", "Salad", "Burger", "Protein bar"]);
    expect(meals.results.map((meal) => meal.calories_kcal)).toEqual([640, 220, 700, 190]);
    const ramen = meals.results[0];
    const photos = await database.prepare("SELECT COUNT(*) AS n FROM meal_photos WHERE meal_id = ?").bind(ramen?.id).first<{ n: number }>();
    expect(photos?.n).toBe(2);
    const ramenItems = await database
      .prepare("SELECT name, calories_kcal FROM meal_items WHERE meal_id = ? AND deleted_at IS NULL")
      .bind(ramen?.id)
      .all<{ name: string; calories_kcal: number }>();
    expect(ramenItems.results).toEqual([{ name: "Ramen", calories_kcal: 640 }]);
  });

  it("adds a new dish to a related meal and leaves an unrelated photo as its own meal", async () => {
    const user = await signIn("extradish");
    await consent(user.access_token);
    const firstImage = jpeg(61);
    const createdResponse = await analyze(user.access_token, firstImage, "1111000011110000", {
      captured_at: "2026-11-29T19:22:00.000Z",
      local_date: "2026-11-29",
      upload_to_google_photos: false,
      force_meal: true,
    });
    expect(createdResponse.status).toBe(201);
    const created = await createdResponse.json();
    expect(created.meal.calories_kcal).toBe(150.7);

    groupMode = "extra";
    const added = await analyzeGroup(
      user.access_token,
      [
        { image: firstImage, dhash: "1111000011110000", capturedAt: "2026-11-29T19:22:00.000Z", localDate: "2026-11-29", role: "context" },
        { image: jpeg(62), dhash: "2222000022220000", capturedAt: "2026-11-29T19:27:00.000Z", localDate: "2026-11-29", role: "new", forceMeal: true },
      ],
      created.meal.id,
    );
    expect(added.status).toBe(200);
    const addedBody = await added.json();
    expect(addedBody.meal.id).toBe(created.meal.id);
    expect(addedBody.meal.calories_kcal).toBe(270.7);
    expect(addedBody.meal.items.map((item: { name: string }) => item.name).sort()).toEqual(["Chicken", "Miso soup", "Rice"]);
    expect(addedBody.meal.photo_ids).toHaveLength(2);
    const stillOne = await database.prepare("SELECT COUNT(*) AS n FROM meals WHERE user_id = ? AND deleted_at IS NULL").bind(user.userId).first<{ n: number }>();
    expect(stillOne?.n).toBe(1);

    groupMode = "unrelated";
    const separate = await analyzeGroup(
      user.access_token,
      [
        { image: firstImage, dhash: "1111000011110000", capturedAt: "2026-11-29T19:22:00.000Z", localDate: "2026-11-29", role: "context" },
        { image: jpeg(63), dhash: "3333000033330000", capturedAt: "2026-11-29T19:30:00.000Z", localDate: "2026-11-29", role: "new", forceMeal: true },
      ],
      created.meal.id,
    );
    expect(separate.status).toBe(201);
    const separateBody = await separate.json();
    expect(separateBody.same_meal).toBe(false);
    expect(separateBody.meal.id).not.toBe(created.meal.id);
    expect(separateBody.meal.name).toBe("Cookie");
    expect(separateBody.meal.calories_kcal).toBe(180);
    expect(separateBody.meal.photo_ids).toHaveLength(1);
    const original = await database.prepare("SELECT calories_kcal FROM meals WHERE id = ?").bind(created.meal.id).first<{ calories_kcal: number }>();
    expect(original?.calories_kcal).toBe(270.7);
    const originalPhotos = await database.prepare("SELECT COUNT(*) AS n FROM meal_photos WHERE meal_id = ?").bind(created.meal.id).first<{ n: number }>();
    expect(originalPhotos?.n).toBe(2);
    const live = await database.prepare("SELECT COUNT(*) AS n FROM meals WHERE user_id = ? AND deleted_at IS NULL").bind(user.userId).first<{ n: number }>();
    expect(live?.n).toBe(2);
  });

  it("keeps the salad's itemized breakdown when a later wrap is its own photo", async () => {
    const user = await signIn("saladwrap");
    await consent(user.access_token);
    visionMode = "salad";
    const saladResponse = await analyze(user.access_token, jpeg(71), "0000000000000000", {
      captured_at: "2026-12-01T20:17:16.243Z",
      local_date: "2026-12-01",
      upload_to_google_photos: false,
    });
    expect(saladResponse.status).toBe(201);
    const salad = await saladResponse.json();
    expect(salad.meal.name).toBe("Greek Salad");
    expect(salad.meal.calories_kcal).toBe(319);
    expect(salad.meal.items.map((item: { name: string }) => item.name)).toEqual([
      "Greens and tomatoes",
      "Feta",
      "Olives",
      "Pepperoncini",
      "Olive-oil dressing",
    ]);

    visionMode = "wrap";
    const wrapResponse = await analyze(user.access_token, jpeg(72), "ffffffffffffffff", {
      captured_at: "2026-12-01T20:23:37.074Z",
      local_date: "2026-12-01",
      upload_to_google_photos: false,
    });
    expect(wrapResponse.status).toBe(201);
    const wrap = await wrapResponse.json();
    expect(wrap.meal.id).not.toBe(salad.meal.id);
    expect(wrap.meal.name).toBe("Chicken Gyro Wrap");
    expect(wrap.meal.photo_ids).toEqual([wrap.photo.id]);

    const original = await database
      .prepare("SELECT name, calories_kcal FROM meals WHERE id = ?")
      .bind(salad.meal.id)
      .first<{ name: string; calories_kcal: number }>();
    expect(original).toEqual({ name: "Greek Salad", calories_kcal: 319 });
    const originalItems = await database
      .prepare("SELECT name, calories_kcal FROM meal_items WHERE meal_id = ? AND deleted_at IS NULL ORDER BY sort_order")
      .bind(salad.meal.id)
      .all<{ name: string; calories_kcal: number }>();
    expect(originalItems.results.map((item) => [item.name, item.calories_kcal])).toEqual([
      ["Greens and tomatoes", 36],
      ["Feta", 115],
      ["Olives", 35],
      ["Pepperoncini", 7],
      ["Olive-oil dressing", 126],
    ]);
    const meals = await database.prepare("SELECT COUNT(*) AS n FROM meals WHERE user_id = ? AND deleted_at IS NULL").bind(user.userId).first<{ n: number }>();
    expect(meals?.n).toBe(2);
  });

  it("stores a people-and-tableware portrait as a non-meal and leaves the logged items in place", async () => {
    const user = await signIn("portrait");
    await consent(user.access_token);
    visionMode = "salad";
    const saladResponse = await analyze(user.access_token, jpeg(81), "1111000011110000", {
      captured_at: "2026-12-01T20:17:16.243Z",
      local_date: "2026-12-01",
      upload_to_google_photos: false,
    });
    expect(saladResponse.status).toBe(201);
    const salad = await saladResponse.json();
    groupMode = "same";
    const portrait = await analyzeGroup(
      user.access_token,
      [
        { image: jpeg(81), dhash: "1111000011110000", capturedAt: "2026-12-01T20:17:16.243Z", localDate: "2026-12-01", role: "context" },
        {
          image: jpeg(82),
          dhash: "aaaaaaaaaaaaaaaa",
          capturedAt: "2026-12-01T20:33:08.555Z",
          localDate: "2026-12-01",
          role: "new",
          labels: [
            { id: "people", confidence: 0.9677735567092896 },
            { id: "adult", confidence: 0.9677734375 },
            { id: "structure", confidence: 0.7560818791389465 },
            { id: "furniture", confidence: 0.7451202869415283 },
            { id: "table", confidence: 0.7451171875 },
            { id: "tableware", confidence: 0.5271731615066528 },
            { id: "utensil", confidence: 0.5271731615066528 },
            { id: "drinking_glass", confidence: 0.5263671875 },
          ],
        },
      ],
      salad.meal.id,
    );
    expect(portrait.status).toBe(200);
    const body = await portrait.json();
    const fresh = body.groups.find((group: { photo_indexes: number[] }) => group.photo_indexes[0] === 1);
    expect(fresh).toMatchObject({ outcome: "not_meal", meal_id: null });
    const photo = await database
      .prepare("SELECT status, is_meal FROM photos WHERE content_sha256 = ?")
      .bind(await sha256HexBytes(jpeg(82)))
      .first<{ status: string; is_meal: number }>();
    expect(photo).toEqual({ status: "analyzed_non_meal", is_meal: 0 });
    const links = await database.prepare("SELECT COUNT(*) AS n FROM meal_photos WHERE meal_id = ?").bind(salad.meal.id).first<{ n: number }>();
    expect(links?.n).toBe(1);
    const original = await database
      .prepare("SELECT name, calories_kcal FROM meals WHERE id = ?")
      .bind(salad.meal.id)
      .first<{ name: string; calories_kcal: number }>();
    expect(original).toEqual({ name: "Greek Salad", calories_kcal: 319 });
    const items = await database
      .prepare("SELECT name FROM meal_items WHERE meal_id = ? AND deleted_at IS NULL ORDER BY sort_order")
      .bind(salad.meal.id)
      .all<{ name: string }>();
    expect(items.results.map((item) => item.name)).toEqual([
      "Greens and tomatoes",
      "Feta",
      "Olives",
      "Pepperoncini",
      "Olive-oil dressing",
    ]);
  });
});

async function signIn(name: string) {
  const verifier = `${name}${"x".repeat(43)}`.slice(0, 50);
  const started = await post("/api/auth/google/start", {
    redirect_uri: REDIRECT,
    client_challenge: await sha256Base64Url(verifier),
    device: { platform: "ios", id: `device-${name}`.slice(0, 36) },
  });
  expect(started.status).toBe(200);
  const authorize = new URL((await started.json()).authorize_url);
  const stateRow = await database
    .prepare("SELECT payload_json FROM oauth_states WHERE state_hash = ?")
    .bind(await sha256Hex(authorize.searchParams.get("state") ?? ""))
    .first<{ payload_json: string }>();
  pending = {
    nonce: authorize.searchParams.get("nonce") ?? "",
    sub: `sub-${name}`,
    email: `${name}@example.com`,
    name,
    refreshToken: `refresh-${name}`,
  };
  expect(JSON.parse(stateRow!.payload_json).pkce_verifier).toBeTruthy();
  const callback = await app.request(
    `https://fitlogr.com/api/auth/google/callback?code=auth-code&state=${authorize.searchParams.get("state")}`,
    {},
    env(),
  );
  expect(callback.status).toBe(302);
  const exchangeCode = new URL(callback.headers.get("location") ?? "").searchParams.get("exchange_code");
  const exchanged = await post("/api/auth/exchange", {
    exchange_code: exchangeCode,
    client_verifier: verifier,
    device: { platform: "ios", id: `device-${name}`.slice(0, 36) },
  });
  expect(exchanged.status).toBe(200);
  const session = await exchanged.json();
  return { ...session, userId: session.user.id as string };
}

async function consent(token: string) {
  const response = await put("/api/settings", { accept_ai_consent: true, ai_consent_version: "2026-11-23" }, token);
  expect(response.status).toBe(200);
}

async function analyze(token: string, image: Uint8Array, dhash: string, extra: Record<string, unknown> = {}) {
  const capturedAt = typeof extra.captured_at === "string" ? extra.captured_at : "2026-11-23T19:30:00.000Z";
  const localDate = typeof extra.local_date === "string" ? extra.local_date : "2026-11-23";
  const rest = { ...extra };
  delete rest.captured_at;
  delete rest.local_date;
  const metadata = {
    ...rest,
    content_sha256: await sha256HexBytes(image),
    perceptual_hash: dhash,
    captured_at: capturedAt,
    local_date: localDate,
    timezone: "America/Los_Angeles",
    source: "manual",
  };
  const payload = multipart(metadata, image);
  return app.request(
    "https://fitlogr.com/api/photos/analyze",
    {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": payload.contentType },
      body: payload.body,
    },
    env(),
  );
}

async function googleUpload(token: string, photoId: string, image: Uint8Array) {
  const form = new FormData();
  form.append("image", new File([image], "meal.jpg", { type: "image/jpeg" }));
  return app.request(
    `https://fitlogr.com/api/photos/${photoId}/google-upload`,
    { method: "POST", headers: { authorization: `Bearer ${token}` }, body: form },
    env(),
  );
}

async function analyzeGroup(
  token: string,
  photos: {
    image: Uint8Array;
    dhash: string;
    capturedAt: string;
    role?: "new" | "context";
    localDate?: string;
    forceMeal?: boolean;
    labels?: { id: string; confidence: number }[];
  }[],
  candidateMealId?: string,
) {
  const metadata = {
    candidate_meal_id: candidateMealId,
    photos: await Promise.all(
      photos.map(async (photo) => ({
        role: photo.role ?? "new",
        content_sha256: await sha256HexBytes(photo.image),
        perceptual_hash: photo.dhash,
        captured_at: photo.capturedAt,
        local_date: photo.localDate ?? "2026-11-23",
        timezone: "America/Los_Angeles",
        source: "manual" as const,
        upload_to_google_photos: false,
        ...(photo.forceMeal ? { force_meal: true } : {}),
        ...(photo.labels ? { on_device_labels: photo.labels } : {}),
      })),
    ),
  };
  const boundary = "----fitlogrgroup";
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  chunks.push(encoder.encode(`--${boundary}\r\nContent-Disposition: form-data; name="metadata"\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(metadata)}\r\n`));
  for (const photo of photos) {
    chunks.push(encoder.encode(`--${boundary}\r\nContent-Disposition: form-data; name="images"; filename="meal.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`));
    chunks.push(photo.image);
    chunks.push(encoder.encode("\r\n"));
  }
  chunks.push(encoder.encode(`--${boundary}--\r\n`));
  const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const body = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.length;
  }
  return app.request(
    "https://fitlogr.com/api/photos/analyze",
    {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": `multipart/form-data; boundary=${boundary}` },
      body,
    },
    env(),
  );
}

function jpeg(seed: number): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, seed, 0xd9]);
}

function multipart(metadata: unknown, image: Uint8Array): { body: Uint8Array; contentType: string } {
  const boundary = "----fitlogrboundary";
  const encoder = new TextEncoder();
  const prefix = encoder.encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="metadata"\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="meal.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`,
  );
  const suffix = encoder.encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(prefix.length + image.length + suffix.length);
  body.set(prefix, 0);
  body.set(image, prefix.length);
  body.set(suffix, prefix.length + image.length);
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function env() {
  return {
    DB: database,
    ENVIRONMENT: "test",
    GOOGLE_OAUTH_CLIENT_ID: CLIENT_ID,
    GOOGLE_OAUTH_CLIENT_SECRET: CLIENT_SECRET,
    GOOGLE_OAUTH_REDIRECT_URI: "https://fitlogr.com/api/auth/google/callback",
    GOOGLE_PHOTOS_ALBUM_NAME: "fitlogr",
    TOKEN_ENCRYPTION_KEY: btoa("0123456789abcdef0123456789abcdef"),
    SESSION_SECRET: "test-session-secret-with-enough-entropy",
    OPENROUTER_API_KEY: "test-openrouter-key",
    ...(burstLimit ? { VISION_BURST_LIMIT: burstLimit } : {}),
    OPENROUTER_BASE_URL: "https://openrouter.ai/api/v1",
    OPENROUTER_VISION_MODEL: "google/gemini-2.5-flash-lite",
    OPENROUTER_VISION_FALLBACK_MODELS: "openai/gpt-4o-mini",
    APP_URL: "https://fitlogr.com",
    API_BASE_URL: "https://fitlogr.com/api",
  };
}

async function mockFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input);
  if (url === "https://oauth2.googleapis.com/token") {
    const params = new URLSearchParams(String(init?.body ?? ""));
    if (params.get("grant_type") === "refresh_token") {
      if (refreshMode === "revoked") return Response.json({ error: "invalid_grant" }, { status: 400 });
      return Response.json({ access_token: "refreshed-access-token", expires_in: 3600, token_type: "Bearer" });
    }
    if (!pending) return new Response("missing", { status: 400 });
    const idToken = await signIdToken({
      iss: "https://accounts.google.com",
      aud: CLIENT_ID,
      sub: pending.sub,
      email: pending.email,
      email_verified: true,
      name: pending.name,
      nonce: pending.nonce,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    return Response.json({
      access_token: "google-access-token",
      expires_in: 3600,
      refresh_token: pending.refreshToken,
      id_token: idToken,
      scope: GOOGLE_SCOPES.join(" "),
      token_type: "Bearer",
    });
  }
  if (url === "https://www.googleapis.com/oauth2/v3/certs") {
    return new Response(JSON.stringify({ keys: [publicJwk] }), {
      status: 200,
      headers: { "content-type": "application/json", "cache-control": "max-age=0" },
    });
  }
  if (url === "https://openrouter.ai/api/v1/chat/completions") {
    openRouterCalls += 1;
    const body = JSON.parse(String(init?.body ?? "{}"));
    const content = body.messages?.[0]?.content;
    const parts = Array.isArray(content) ? content : [];
    lastVisionImages = parts.filter((part: { type?: string }) => part?.type === "image_url").length;
    lastVisionPrompt = parts.find((part: { type?: string; text?: string }) => part?.type === "text")?.text ?? "";
    const authorization = new Headers(init?.headers).get("authorization");
    if (authorization !== "Bearer test-openrouter-key") return new Response("unauthorized", { status: 401 });
    if (lastVisionImages > 1) {
      const mealGroup = (indexes: number[], name: string, food: { name: string; calories_kcal: number }) => ({
        photo_indexes: indexes,
        classification: "meal",
        is_meal: true,
        confidence: 0.91,
        meal_name: name,
        suggested_meal_type: "dinner",
        notes: null,
        reason: "Same table.",
        burn_kcal: null,
        items: [{ ...food, quantity: 1, unit: "serving", estimated_grams: 120, protein_g: 8, carbs_g: 6, fat_g: 4, confidence: 0.8 }],
      });
      const food = (name: string, calories: number, protein = 10, carbs = 10, fat = 4) => ({
        name,
        quantity: 1,
        unit: "serving",
        estimated_grams: 120,
        calories_kcal: calories,
        protein_g: protein,
        carbs_g: carbs,
        fat_g: fat,
        confidence: 0.8,
      });
      const payload = groupMode === "split"
        ? { same_meal: false, groups: [mealGroup([0], "Lunch", { name: "Ramen", calories_kcal: 640 }), mealGroup([1], "Snack", { name: "Cookie", calories_kcal: 180 })] }
        : groupMode === "mixed"
          ? {
              same_meal: false,
              groups: [
                mealGroup([0, 1], "Ramen", { name: "Ramen", calories_kcal: 640 }),
                mealGroup([2, 3], "Salad", { name: "Salad", calories_kcal: 220 }),
                mealGroup([4], "Burger", { name: "Burger", calories_kcal: 700 }),
                mealGroup([5], "Protein bar", { name: "Protein bar", calories_kcal: 190 }),
              ],
            }
          : groupMode === "unrelated"
            ? { same_meal: false, groups: [mealGroup([0], "Chicken rice bowl", { name: "Chicken", calories_kcal: 100.4 }), mealGroup([1], "Cookie", { name: "Cookie", calories_kcal: 180 })] }
            : groupMode === "extra"
              ? {
                  same_meal: true,
                  groups: [{
                    photo_indexes: Array.from({ length: lastVisionImages }, (_, index) => index),
                    classification: "meal",
                    is_meal: true,
                    confidence: 0.91,
                    meal_name: "Chicken rice bowl",
                    suggested_meal_type: "lunch",
                    notes: null,
                    reason: "Same bowl, plus miso.",
                    burn_kcal: null,
                    items: [food("Chicken", 100.4, 20.2, 0, 3.3), food("Rice", 50.25, 10.1, 5.1, 1.2), food("Miso soup", 120, 6, 10, 4)],
                  }],
                }
        : {
            same_meal: true,
            groups: [{
              photo_indexes: Array.from({ length: lastVisionImages }, (_, index) => index),
              classification: "meal",
              is_meal: true,
              confidence: 0.91,
              meal_name: "Izakaya dinner",
              suggested_meal_type: "dinner",
              notes: null,
              reason: "Same table, two angles.",
              burn_kcal: null,
              items: [
                { name: "Edamame", quantity: 1, unit: "bowl", estimated_grams: 120, calories_kcal: 180, protein_g: 12, carbs_g: 14, fat_g: 8, confidence: 0.8 },
                { name: "Karaage", quantity: 1, unit: "plate", estimated_grams: 160, calories_kcal: 420, protein_g: 32, carbs_g: 18, fat_g: 24, confidence: 0.8 },
                { name: "Agedashi tofu", quantity: 1, unit: "bowl", estimated_grams: 140, calories_kcal: 220, protein_g: 12, carbs_g: 16, fat_g: 12, confidence: 0.8 },
              ],
            }],
          };
      return Response.json({
        choices: [{ message: { content: JSON.stringify(payload) } }],
        usage: { prompt_tokens: 80, completion_tokens: 40, cost: 0.00008 },
      });
    }
    if (visionMode === "bad_json" && body.model === "google/gemini-2.5-flash-lite") {
      return Response.json({ choices: [{ message: { content: "not-json" } }], usage: { prompt_tokens: 11, completion_tokens: 1 } });
    }
    if (visionMode === "not_meal" || visionMode === "ignore") {
      return Response.json({
        choices: [{ message: { content: JSON.stringify({ classification: visionMode === "ignore" ? "ignore" : "not_meal", is_meal: false, confidence: 0.9, meal_name: null, suggested_meal_type: null, notes: "A dog", reason: "Not food", burn_kcal: null, items: [] }) } }],
        usage: { prompt_tokens: 20, completion_tokens: 8, cost: 0.00002 },
      });
    }
    if (visionMode === "priced_ignore") {
      return Response.json({
        choices: [{
          message: {
            content: JSON.stringify({
              classification: "ignore",
              is_meal: false,
              confidence: 0.4,
              meal_name: null,
              suggested_meal_type: null,
              notes: null,
              reason: "Sealed bar, partial wrapper.",
              burn_kcal: null,
              items: [{ name: "Pumpkin pie protein bar", quantity: 1, unit: "bar", estimated_grams: 60, calories_kcal: 190, protein_g: 20, carbs_g: 22, fat_g: 8, confidence: 0.7 }],
            }),
          },
        }],
        usage: { prompt_tokens: 20, completion_tokens: 12, cost: 0.00002 },
      });
    }
    if (visionMode === "salad" || visionMode === "wrap") {
      const salad = visionMode === "salad";
      return Response.json({
        choices: [{
          message: {
            content: JSON.stringify(salad ? SALAD_LABEL : WRAP_LABEL),
          },
        }],
        usage: { prompt_tokens: 30, completion_tokens: 20, cost: 0.00005 },
      });
    }
    if (visionMode === "workout") {
      return Response.json({
        choices: [{
          message: {
            content: JSON.stringify({
              classification: "workout",
              is_meal: false,
              confidence: 0.88,
              meal_name: null,
              suggested_meal_type: null,
              notes: null,
              reason: "Treadmill console",
              burn_kcal: 420,
              items: [{ name: "Treadmill", quantity: 1, unit: "session", calories_kcal: 420, protein_g: 0, carbs_g: 0, fat_g: 0, confidence: 0.8 }],
            }),
          },
        }],
        usage: { prompt_tokens: 20, completion_tokens: 8, cost: 0.00002 },
      });
    }
    return Response.json({
      choices: [{ message: { content: JSON.stringify(MEAL) } }],
      usage: { prompt_tokens: 30, completion_tokens: 20, cost: 0.00005 },
    });
  }
  if (url.startsWith("https://photoslibrary.googleapis.com/v1/albums")) {
    const method = init?.method ?? "GET";
    if (method === "POST") {
      return Response.json({ id: "album-fitlogr", title: "fitlogr", productUrl: "https://photos.google.com/album/fitlogr" });
    }
    return Response.json({ albums: [] });
  }
  if (url === "https://photoslibrary.googleapis.com/v1/uploads") {
    uploadCalls += 1;
    const headers = new Headers(init?.headers);
    if (!headers.get("authorization")?.startsWith("Bearer ")) return new Response("unauthorized", { status: 401 });
    return new Response("upload-token-1", { status: 200 });
  }
  if (url === "https://photoslibrary.googleapis.com/v1/mediaItems:batchCreate") {
    batchCalls += 1;
    const body = JSON.parse(String(init?.body ?? "{}"));
    expect(body.albumId).toBe("album-fitlogr");
    expect(body.newMediaItems[0].simpleMediaItem.uploadToken).toBe("upload-token-1");
    return Response.json({ newMediaItemResults: [{ mediaItem: { id: `media-${batchCalls}` }, status: { message: "Success" } }] });
  }
  if (url.startsWith("https://photoslibrary.googleapis.com/v1/mediaItems/")) {
    if (mediaMode === "missing") return new Response(JSON.stringify({ error: { message: "not found" } }), { status: 404 });
    if (mediaMode === "quota") return new Response(JSON.stringify({ error: { status: "RESOURCE_EXHAUSTED", message: "Quota exceeded" } }), { status: 429 });
    return Response.json({ id: url.split("/").pop(), baseUrl: "https://lh3.googleusercontent.com/lr/meal-photo" });
  }
  return new Response("not found", { status: 404 });
}

async function signIdToken(payload: Record<string, unknown>): Promise<string> {
  const encoded = `${jsonToBase64Url({ alg: "RS256", typ: "JWT", kid: "test-key" })}.${jsonToBase64Url(payload)}`;
  const signature = await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, privateKey, encodeUtf8(encoded));
  return `${encoded}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

async function expectMergedOrder(
  name: string,
  firstImage: Uint8Array,
  firstHash: string,
  firstAt: string,
  secondImage: Uint8Array,
  secondHash: string,
  secondAt: string,
) {
  const user = await signIn(name);
  await consent(user.access_token);
  groupMode = "same";
  const createdResponse = await analyze(user.access_token, firstImage, firstHash, {
    captured_at: firstAt,
    local_date: "2026-11-29",
    upload_to_google_photos: false,
    force_meal: true,
  });
  expect(createdResponse.status).toBe(201);
  const created = await createdResponse.json();
  const mergedResponse = await analyzeGroup(
    user.access_token,
    [
      { image: firstImage, dhash: firstHash, capturedAt: firstAt, localDate: "2026-11-29", role: "context" },
      { image: secondImage, dhash: secondHash, capturedAt: secondAt, localDate: "2026-11-29", role: "new", forceMeal: true },
    ],
    created.meal.id,
  );
  expect(mergedResponse.status).toBe(200);
  const body = await mergedResponse.json();
  expect(lastVisionImages).toBe(2);
  expect(body.same_meal).toBe(true);
  expect(body.meal.id).toBe(created.meal.id);
  expect(body.meal.photo_ids).toHaveLength(2);
  expect(body.meal.photo_ids).toContain(created.photo.id);
  expect(body.meal.items.map((item: { name: string }) => item.name).sort()).toEqual(["Agedashi tofu", "Edamame", "Karaage"]);
  const attached = body.groups.find((group: { photo_indexes: number[] }) => group.photo_indexes[0] === 1);
  expect(attached).toMatchObject({ outcome: "attached", meal_id: created.meal.id });
  const live = await database.prepare("SELECT COUNT(*) AS n FROM meals WHERE user_id = ? AND deleted_at IS NULL").bind(user.userId).first<{ n: number }>();
  expect(live?.n).toBe(1);
  const linked = await database.prepare("SELECT COUNT(*) AS n FROM meal_photos WHERE meal_id = ?").bind(created.meal.id).first<{ n: number }>();
  expect(linked?.n).toBe(2);
}

function del(path: string, token: string) {
  return app.request(`https://fitlogr.com${path}`, { method: "DELETE", headers: { authorization: `Bearer ${token}` } }, env());
}

function post(path: string, body: unknown, token?: string) {
  return app.request(
    `https://fitlogr.com${path}`,
    {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    },
    env(),
  );
}

function put(path: string, body: unknown, token: string) {
  return app.request(
    `https://fitlogr.com${path}`,
    {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    },
    env(),
  );
}

function get(path: string, token?: string) {
  return app.request(`https://fitlogr.com${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }, env());
}
