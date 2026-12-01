import { DEBUG_CASE_LIMITS } from "@fitlogr/shared";
import { File, Paths } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { getAssetInfoAsync, getAssetsAsync, MediaType, SortBy } from "expo-media-library/legacy";
import { localDateISO, timestampToDate } from "./dates";
import { libraryAssetKey, localDayWindow, type DebugPhotoRef } from "./debugUpload";
import { storedPhotoReadAttempts } from "./photos/displayUri";

export interface LibraryPhotoListing {
  photos: DebugPhotoRef[];
  window: "native" | "recent" | "unavailable";
  error?: string;
}

/**
 * Photos taken on this local calendar day, including ones the scanner has not stored yet.
 * The legacy library query can filter by creation time. If that window comes back empty, a short
 * newest-first walk applies the same local-day bounds in JavaScript.
 */
export async function listLibraryPhotosForLocalDate(localDate: string, cap: number): Promise<LibraryPhotoListing> {
  const window = localDayWindow(localDate);
  try {
    const native = await queryLibrary(localDate, window, cap, true);
    if (native.length > 0) return { photos: native, window: "native" };
  } catch (error) {
    return { photos: [], window: "unavailable", error: error instanceof Error ? error.message : "Could not read the photo library." };
  }
  try {
    const recent = await queryLibrary(localDate, window, cap, false);
    return { photos: recent, window: "recent" };
  } catch (error) {
    return { photos: [], window: "unavailable", error: error instanceof Error ? error.message : "Could not read the photo library." };
  }
}

/** Resize one photo to a JPEG that fits in a D1 row. A failure is thrown so the caller can continue. */
export async function readDebugJpeg(photo: DebugPhotoRef): Promise<{ bytes: Uint8Array; filename: string }> {
  const candidates = await debugJpegCandidates(photo);
  if (candidates.length === 0) throw new Error("This photo is not on this phone.");
  let last: unknown = null;
  for (const uri of candidates) {
    try {
      const bytes = await resizeUntilFit(uri);
      if (bytes.byteLength > 0) return { bytes, filename: photo.filename || "photo.jpg" };
    } catch (error) {
      last = error;
    }
  }
  if (last instanceof Error) throw last;
  throw new Error("This photo could not be read.");
}

async function debugJpegCandidates(photo: DebugPhotoRef): Promise<string[]> {
  const candidates: string[] = [];
  const library = await resolveLibraryUri(photo);
  if (library) candidates.push(library);
  let documentDirectory: string | null = null;
  try {
    documentDirectory = Paths.document.uri || null;
  } catch {
    documentDirectory = null;
  }
  for (const uri of storedPhotoReadAttempts(
    [textOrNull(photo.metadata.fallbackUri), textOrNull(photo.metadata.uri), textOrNull(photo.metadata.thumbUri)],
    documentDirectory,
  )) {
    if (!candidates.includes(uri)) candidates.push(uri);
  }
  return candidates;
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

async function resolveLibraryUri(photo: DebugPhotoRef): Promise<string | null> {
  if (photo.assetId.startsWith("file://")) return photo.assetId;
  try {
    const info = await getAssetInfoAsync(photo.assetId, { shouldDownloadFromNetwork: true });
    return info.localUri || info.uri || null;
  } catch {
    return null;
  }
}

async function resizeUntilFit(uri: string): Promise<Uint8Array<ArrayBuffer>> {
  const qualities = [DEBUG_CASE_LIMITS.jpegQuality, 0.5, 0.35];
  let bytes = new Uint8Array();
  for (const quality of qualities) {
    bytes = await resizeDebugJpeg(uri, quality);
    if (bytes.byteLength > 0 && bytes.byteLength <= DEBUG_CASE_LIMITS.jpegTargetBytes) break;
  }
  if (bytes.byteLength > DEBUG_CASE_LIMITS.photoMaxBytes) throw new Error("This photo is still too large to upload.");
  return bytes;
}

async function resizeDebugJpeg(uri: string, compress: number): Promise<Uint8Array<ArrayBuffer>> {
  const context = ImageManipulator.manipulate(uri, {
    maxWidth: DEBUG_CASE_LIMITS.jpegMaxEdgePx,
    maxHeight: DEBUG_CASE_LIMITS.jpegMaxEdgePx,
  });
  const image = await context.renderAsync();
  const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress });
  const raw = await new File(saved.uri).bytes();
  const buffer = new ArrayBuffer(raw.byteLength);
  const bytes = new Uint8Array(buffer);
  bytes.set(raw);
  return bytes;
}

async function queryLibrary(
  localDate: string,
  window: { createdAfter: number; createdBefore: number },
  cap: number,
  useWindow: boolean,
): Promise<DebugPhotoRef[]> {
  const photos: DebugPhotoRef[] = [];
  const seen = new Set<string>();
  let after: string | undefined;
  let older = 0;
  const maxPages = useWindow ? 8 : 6;
  for (let page = 0; page < maxPages && photos.length < cap; page += 1) {
    const pageInfo = await getAssetsAsync({
      first: 40,
      ...(after ? { after } : {}),
      mediaType: MediaType.photo,
      sortBy: SortBy.creationTime,
      ...(useWindow ? { createdAfter: window.createdAfter, createdBefore: window.createdBefore } : {}),
    });
    for (const asset of pageInfo.assets) {
      const captured = timestampToDate(asset.creationTime);
      if (!captured || localDateISO(captured) !== localDate) {
        if (!useWindow && captured && captured.getTime() < window.createdAfter) older += 1;
        continue;
      }
      const key = libraryAssetKey(asset.id);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      photos.push({
        assetId: asset.id,
        photoId: null,
        filename: asset.filename || null,
        localDate,
        status: "unscanned",
        source: "library",
        metadata: {
          width: asset.width,
          height: asset.height,
          creationTime: asset.creationTime,
          filename: asset.filename,
        },
      });
      if (photos.length >= cap) break;
    }
    if (!useWindow && older >= 40) break;
    if (!pageInfo.hasNextPage || !pageInfo.endCursor) break;
    after = pageInfo.endCursor;
  }
  return photos;
}
