import { DEBUG_CASE_LIMITS } from "@fitlogr/shared";
import { ApiError } from "../http";

export interface ClampedPayload {
  json: string;
  truncated: boolean;
}

/** Shrinks a debug payload until its JSON fits in one D1 row. */
export function clampDebugPayload(value: unknown): ClampedPayload {
  let current = value;
  let truncated = false;
  for (let attempt = 0; attempt < 24; attempt += 1) {
    let json: string;
    try {
      json = JSON.stringify(current) ?? "null";
    } catch {
      return { json: JSON.stringify({ truncated: true, note: "Debug payload could not be stored." }), truncated: true };
    }
    if (json.length <= DEBUG_CASE_LIMITS.payloadMaxChars) return { json, truncated };
    truncated = true;
    current = shrinkOnce(current);
  }
  return { json: JSON.stringify({ truncated: true, note: "Debug payload was too large to store." }), truncated: true };
}

export function decodeDebugJpeg(value: string): { bytes: Uint8Array; base64: string } {
  const cleaned = value.replace(/\s/g, "");
  if (cleaned.length > DEBUG_CASE_LIMITS.photoMaxBase64Chars || cleaned.length < 8) {
    throw new ApiError(400, "VALIDATION_ERROR", "Photo must be base64 JPEG data.");
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned) || cleaned.length % 4 !== 0) {
    throw new ApiError(400, "VALIDATION_ERROR", "Photo must be base64 JPEG data.");
  }
  let binary: string;
  try {
    binary = atob(cleaned);
  } catch {
    throw new ApiError(400, "VALIDATION_ERROR", "Photo must be base64 JPEG data.");
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index) & 0xff;
  if (bytes.byteLength > DEBUG_CASE_LIMITS.photoMaxBytes) {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "Photo must be under 650 KB after resizing.");
  }
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new ApiError(400, "VALIDATION_ERROR", "Photo must be a JPEG.");
  }
  return { bytes, base64: cleaned };
}

export function metadataJson(value: unknown): string | null {
  if (value == null) return null;
  try {
    const json = JSON.stringify(value);
    if (!json || json === "null" || json === "undefined") return null;
    if (json.length > 12_000) return JSON.stringify({ truncated: true });
    return json;
  } catch {
    return JSON.stringify({ truncated: true });
  }
}

function shrinkOnce(value: unknown): unknown {
  if (typeof value === "string") return value.length <= 1 ? "" : value.slice(0, Math.floor(value.length / 2));
  if (Array.isArray(value)) return value.length <= 1 ? [] : value.slice(0, Math.floor(value.length / 2));
  if (!value || typeof value !== "object") {
    return { truncated: true, note: "Debug payload was too large to store." };
  }
  const record: Record<string, unknown> = { ...(value as Record<string, unknown>) };
  let bestKey: string | null = null;
  let bestSize = 0;
  for (const [key, child] of Object.entries(record)) {
    if (key === "truncated") continue;
    const shrinkable =
      (typeof child === "string" && child.length > 80) ||
      (Array.isArray(child) && child.length > 0) ||
      (child != null && typeof child === "object");
    if (!shrinkable) continue;
    let size = 0;
    try {
      size = JSON.stringify(child)?.length ?? 0;
    } catch {
      size = 1;
    }
    if (size > bestSize) {
      bestSize = size;
      bestKey = key;
    }
  }
  if (!bestKey) return { truncated: true, note: "Debug payload was too large to store." };
  record[bestKey] = shrinkOnce(record[bestKey]);
  record.truncated = true;
  return record;
}
