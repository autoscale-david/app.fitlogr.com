import { DEBUG_CASE_LIMITS, debugCaseReference, type DebugCaseCreate, type DebugCasePhotoUpload } from "@fitlogr/shared";
import { ApiError } from "../http";
import { clampDebugPayload, decodeDebugJpeg, metadataJson } from "./payload";

const PHOTO_CAP = DEBUG_CASE_LIMITS.photosPerCase;

export interface DebugCaseCreated {
  case_id: string;
  reference: string;
  expires_at: string;
}

export async function createDebugCase(db: D1Database, userId: string, body: DebugCaseCreate, now: Date): Promise<DebugCaseCreated> {
  await purgeExpiredDebugCases(db, now);
  const email = await userLabel(db, userId);
  const caseId = await newCaseId(db);
  const reference = debugCaseReference(email, body.local_date, caseId);
  const payload = clampDebugPayload(body.payload);
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + DEBUG_CASE_LIMITS.ttlMs).toISOString();
  await db
    .prepare(
      `INSERT INTO debug_cases (
         id, user_id, user_email, local_date, scope, reference, payload_json, photo_count, created_at, expires_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    )
    .bind(caseId, userId, email, body.local_date, body.scope, reference, payload.json, createdAt, expiresAt)
    .run();
  return { case_id: caseId, reference, expires_at: expiresAt };
}

export async function addDebugCasePhoto(
  db: D1Database,
  userId: string,
  caseId: string,
  body: DebugCasePhotoUpload,
  now: Date,
): Promise<{ id: string; byte_size: number }> {
  await purgeExpiredDebugCases(db, now);
  const existing = await db
    .prepare(`SELECT photo_count FROM debug_cases WHERE id = ? AND user_id = ? AND expires_at >= ?`)
    .bind(caseId, userId, now.toISOString())
    .first<{ photo_count: number }>();
  if (!existing) throw new ApiError(404, "NOT_FOUND", "Debug case not found");
  if (Number(existing.photo_count) >= PHOTO_CAP) {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", `This debug case already has ${PHOTO_CAP} photos.`);
  }
  const image = decodeDebugJpeg(body.image_base64);
  const photoId = crypto.randomUUID();
  await db.batch([
    db
      .prepare(
        `INSERT INTO debug_case_photos (
           id, case_id, user_id, sort_order, asset_id, photo_id, filename, content_type, byte_size, metadata_json, image_base64
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'image/jpeg', ?, ?, ?)`,
      )
      .bind(
        photoId,
        caseId,
        userId,
        body.sort_order ?? 0,
        body.asset_id ?? null,
        body.photo_id ?? null,
        cleanFilename(body.filename),
        image.bytes.byteLength,
        metadataJson(body.metadata),
        image.base64,
      ),
    db.prepare(`UPDATE debug_cases SET photo_count = photo_count + 1 WHERE id = ? AND user_id = ?`).bind(caseId, userId),
  ]);
  return { id: photoId, byte_size: image.bytes.byteLength };
}

export async function listDebugCases(db: D1Database, userId: string, now: Date) {
  const rows = await db
    .prepare(
      `SELECT id AS case_id, reference, local_date, scope, photo_count, created_at, expires_at
       FROM debug_cases
       WHERE user_id = ? AND expires_at >= ?
       ORDER BY created_at DESC
       LIMIT 50`,
    )
    .bind(userId, now.toISOString())
    .all<{
      case_id: string;
      reference: string;
      local_date: string;
      scope: string;
      photo_count: number;
      created_at: string;
      expires_at: string;
    }>();
  return { cases: rows.results };
}

export async function getDebugCase(db: D1Database, userId: string, caseId: string, now: Date) {
  const row = await db
    .prepare(
      `SELECT id, user_email, local_date, scope, reference, payload_json, photo_count, created_at, expires_at
       FROM debug_cases
       WHERE id = ? AND user_id = ? AND expires_at >= ?`,
    )
    .bind(caseId, userId, now.toISOString())
    .first<{
      id: string;
      user_email: string;
      local_date: string;
      scope: string;
      reference: string;
      payload_json: string;
      photo_count: number;
      created_at: string;
      expires_at: string;
    }>();
  if (!row) throw new ApiError(404, "NOT_FOUND", "Debug case not found");
  const photos = await db
    .prepare(
      `SELECT id, sort_order, asset_id, photo_id, filename, content_type, byte_size
       FROM debug_case_photos
       WHERE case_id = ? AND user_id = ?
       ORDER BY sort_order ASC, id ASC`,
    )
    .bind(caseId, userId)
    .all<{
      id: string;
      sort_order: number;
      asset_id: string | null;
      photo_id: string | null;
      filename: string | null;
      content_type: string;
      byte_size: number;
    }>();
  return {
    case_id: row.id,
    user_email: row.user_email,
    local_date: row.local_date,
    scope: row.scope,
    reference: row.reference,
    photo_count: Number(row.photo_count),
    created_at: row.created_at,
    expires_at: row.expires_at,
    payload: parsePayload(row.payload_json),
    photos: photos.results,
  };
}

export async function readDebugCasePhoto(db: D1Database, userId: string, caseId: string, photoId: string, now: Date): Promise<Uint8Array> {
  const row = await db
    .prepare(
      `SELECT p.image_base64
       FROM debug_case_photos p
       JOIN debug_cases c ON c.id = p.case_id
       WHERE p.id = ? AND p.case_id = ? AND c.user_id = ? AND c.expires_at >= ?`,
    )
    .bind(photoId, caseId, userId, now.toISOString())
    .first<{ image_base64: string }>();
  if (!row) throw new ApiError(404, "NOT_FOUND", "Debug photo not found");
  try {
    return decodeDebugJpeg(row.image_base64).bytes;
  } catch {
    throw new ApiError(500, "INTERNAL_ERROR", "Stored photo could not be read.");
  }
}

export async function deleteDebugCase(db: D1Database, userId: string, caseId: string, now: Date): Promise<void> {
  await purgeExpiredDebugCases(db, now);
  const existing = await db.prepare(`SELECT id FROM debug_cases WHERE id = ? AND user_id = ?`).bind(caseId, userId).first<{ id: string }>();
  if (!existing) throw new ApiError(404, "NOT_FOUND", "Debug case not found");
  await db.batch([
    db.prepare(`DELETE FROM debug_case_photos WHERE case_id = ? AND user_id = ?`).bind(caseId, userId),
    db.prepare(`DELETE FROM debug_cases WHERE id = ? AND user_id = ?`).bind(caseId, userId),
  ]);
}

export async function purgeExpiredDebugCases(db: D1Database, now: Date): Promise<void> {
  const stamp = now.toISOString();
  await db.batch([
    db.prepare(`DELETE FROM debug_case_photos WHERE case_id IN (SELECT id FROM debug_cases WHERE expires_at < ?)`).bind(stamp),
    db.prepare(`DELETE FROM debug_cases WHERE expires_at < ?`).bind(stamp),
  ]);
}

async function userLabel(db: D1Database, userId: string): Promise<string> {
  const row = await db.prepare(`SELECT email FROM users WHERE id = ?`).bind(userId).first<{ email: string }>();
  const email = row?.email?.trim();
  return email || userId;
}

async function newCaseId(db: D1Database): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const bytes = new Uint8Array(5);
    crypto.getRandomValues(bytes);
    const caseId = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    const existing = await db.prepare(`SELECT id FROM debug_cases WHERE id = ?`).bind(caseId).first<{ id: string }>();
    if (!existing) return caseId;
  }
  throw new ApiError(500, "INTERNAL_ERROR", "Could not create a debug case.");
}

function parsePayload(json: string): unknown {
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return null;
  }
}

function cleanFilename(value: string | undefined): string {
  const base = (value ?? "").split(/[/\\]/).pop()?.replace(/[^\w.\- ]+/g, "").trim() ?? "";
  return (base || "photo.jpg").slice(0, 180);
}
