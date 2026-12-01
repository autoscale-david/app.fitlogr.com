import { debugCaseReference, type DebugCaseScope } from "@fitlogr/shared";
import { calendarDay, localDateISO, parseLocalDate } from "./dates";

export { debugCaseReference };

/** Newest photos uploaded from the Debug Log. The JSON payload can still describe the whole day. */
export const DEBUG_GLOBAL_PHOTO_CAP = 24;
/** Safety cap for one local day so a full camera roll still finishes. The JSON payload still lists every photo. */
export const DEBUG_DAY_PHOTO_CAP = 80;

export interface DebugPhotoRef {
  assetId: string;
  photoId: string | null;
  filename: string | null;
  localDate: string;
  status: string | null;
  source: "stored" | "library";
  metadata: Record<string, unknown>;
}

export interface StoredDebugPhoto {
  id: string;
  remotePhotoId?: string | null;
  captureDate?: string | null;
  aiState?: string | null;
  uri?: string | null;
  thumbUri?: string | null;
  verdict?: string | null;
  labels?: { id: string; confidence: number }[];
  classification?: string | null;
  capturedAt?: string | null;
  error?: string | null;
}

export interface DebugUploadClient {
  createCase(body: {
    local_date: string;
    scope: DebugCaseScope;
    payload: Record<string, unknown>;
  }): Promise<{ case_id: string; reference: string; expires_at: string }>;
  uploadPhoto(
    caseId: string,
    body: {
      asset_id: string | null;
      photo_id: string | null;
      filename: string;
      sort_order: number;
      metadata: Record<string, unknown>;
      image_base64: string;
    },
  ): Promise<void>;
  readPhoto(photo: DebugPhotoRef): Promise<{ bytes: Uint8Array; filename: string }>;
  onProgress?: (label: string) => void;
}

export interface DebugUploadResult {
  caseId: string;
  reference: string;
  expiresAt: string;
  uploaded: number;
  failures: { assetId: string; error: string }[];
}

/** Local midnight through the next local midnight, as absolute instants. */
export function localDayWindow(localDate: string): { createdAfter: number; createdBefore: number } {
  const start = parseLocalDate(localDate);
  start.setHours(0, 0, 0, 0);
  const end = parseLocalDate(localDate);
  end.setDate(end.getDate() + 1);
  end.setHours(0, 0, 0, 0);
  return { createdAfter: start.getTime(), createdBefore: end.getTime() };
}

/**
 * Most recent local date that has a photo, meal, or workout.
 * When nothing has been logged, today's local date is used.
 */
export function selectGlobalDebugDate(
  days: readonly { date: string; photos: number; meals: number; workouts: number }[],
  today: string,
): string {
  let best = "";
  for (const day of days) {
    if (day.photos <= 0 && day.meals <= 0 && day.workouts <= 0) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day.date)) continue;
    if (day.date > best) best = day.date;
  }
  return best || today;
}

/** iOS `ph://UUID/L0/001` and a bare UUID are the same photo. */
export function libraryAssetKey(id: string): string {
  const trimmed = id.trim();
  if (!trimmed) return "";
  if (trimmed.includes("://") && !trimmed.startsWith("ph://")) return trimmed;
  const body = trimmed.startsWith("ph://") ? trimmed.slice(5) : trimmed;
  const slash = body.indexOf("/");
  return (slash === -1 ? body : body.slice(0, slash)) || trimmed;
}

/**
 * Every stored status is kept, including photos that were never analyzed.
 * Library photos already present in the log are not added twice. Stored rows win.
 */
export function collectDebugPhotos(
  stored: readonly DebugPhotoRef[],
  library: readonly DebugPhotoRef[],
  cap: number,
): { photos: DebugPhotoRef[]; omitted: number } {
  const limit = Number.isFinite(cap) ? Math.max(0, Math.floor(cap)) : 0;
  const seen = new Set<string>();
  const unique: DebugPhotoRef[] = [];
  for (const photo of [...stored, ...library]) {
    const key = libraryAssetKey(photo.assetId);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(photo);
  }
  return { photos: unique.slice(0, limit), omitted: Math.max(0, unique.length - limit) };
}

export function storedDebugPhoto(row: StoredDebugPhoto, localDate: string): DebugPhotoRef {
  const date = calendarDay(row.captureDate) || localDate;
  return {
    assetId: row.id,
    photoId: row.remotePhotoId ?? null,
    filename: null,
    localDate: date,
    status: row.aiState ?? null,
    source: "stored",
    metadata: {
      status: row.aiState ?? null,
      verdict: row.verdict ?? null,
      labels: row.labels ?? [],
      classification: row.classification ?? null,
      capturedAt: row.capturedAt ?? null,
      error: row.error ?? null,
      fallbackUri: row.uri || row.thumbUri || null,
      uri: row.uri ?? null,
      thumbUri: row.thumbUri ?? null,
    },
  };
}

export function uploadProgressLabel(done: number, total: number): string {
  return `Uploading ${done}/${total}...`;
}

export function uploadConfirmation(reference: string): string {
  return `Uploaded & copied ${reference}`;
}

/** Copies `user:date:case_id` and returns the confirmation line. */
export function finishDebugUpload(reference: string, copy: (text: string) => boolean): string {
  const copied = copy(reference);
  return copied ? uploadConfirmation(reference) : `Uploaded ${reference}`;
}

export function uploadFailureMessage(error: unknown): string {
  const name = error instanceof Error ? error.name : "";
  if (name === "OfflineError" || (error instanceof Error && error.message === "You are offline")) {
    return "You are offline. The debug case was not uploaded.";
  }
  if (name === "SessionExpired") return "Sign in again to upload a debug case.";
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return "The debug case was not uploaded.";
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

export function debugPhotoFilename(name: string | null | undefined, assetId: string): string {
  const base = (name ?? "").split(/[/\\]/).pop()?.replace(/[^\w.\- ]+/g, "").trim() ?? "";
  if (base) return base.slice(0, 180);
  const key = libraryAssetKey(assetId).replace(/[^\w.\-]+/g, "").slice(0, 40);
  return `${key || "photo"}.jpg`;
}

export async function uploadDebugCase(input: {
  localDate: string;
  scope: DebugCaseScope;
  payload: Record<string, unknown>;
  photos: readonly DebugPhotoRef[];
  client: DebugUploadClient;
}): Promise<DebugUploadResult> {
  const photos = [...input.photos];
  const prepared: { photo: DebugPhotoRef; index: number; bytes: Uint8Array; filename: string }[] = [];
  const failures: { assetId: string; error: string }[] = [];
  if (photos.length === 0) input.client.onProgress?.("Uploading...");
  for (let index = 0; index < photos.length; index += 1) {
    const photo = photos[index]!;
    input.client.onProgress?.(uploadProgressLabel(index + 1, photos.length));
    try {
      const read = await input.client.readPhoto(photo);
      if (!read.bytes?.byteLength) throw new Error("This photo could not be read.");
      prepared.push({ photo, index, bytes: read.bytes, filename: read.filename });
    } catch (error) {
      failures.push({
        assetId: photo.assetId,
        error: error instanceof Error && error.message.trim() ? error.message.trim() : "Could not read this photo.",
      });
    }
  }
  const created = await input.client.createCase({
    local_date: input.localDate,
    scope: input.scope,
    payload: {
      ...input.payload,
      photoFailures: failures,
      photoPlan: photos.map((photo) => ({
        assetId: photo.assetId,
        photoId: photo.photoId,
        filename: photo.filename,
        localDate: photo.localDate,
        status: photo.status,
        source: photo.source,
        failed: failures.some((failure) => failure.assetId === photo.assetId),
      })),
    },
  });
  for (const item of prepared) {
    input.client.onProgress?.(uploadProgressLabel(item.index + 1, photos.length));
    await input.client.uploadPhoto(created.case_id, {
      asset_id: item.photo.assetId,
      photo_id: item.photo.photoId,
      filename: debugPhotoFilename(item.filename || item.photo.filename, item.photo.assetId),
      sort_order: item.index,
      metadata: publicMetadata(item.photo.metadata),
      image_base64: bytesToBase64(item.bytes),
    });
  }
  return {
    caseId: created.case_id,
    reference: created.reference,
    expiresAt: created.expires_at,
    uploaded: prepared.length,
    failures,
  };
}

export function todayLocalDate(): string {
  return localDateISO();
}

function publicMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...metadata };
  delete copy.fallbackUri;
  delete copy.uri;
  delete copy.thumbUri;
  return copy;
}
