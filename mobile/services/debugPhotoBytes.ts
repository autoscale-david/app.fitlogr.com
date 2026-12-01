import { DEBUG_CASE_LIMITS } from "@fitlogr/shared";
import { File } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { getAssetInfoAsync, getAssetsAsync, MediaType, SortBy } from "expo-media-library/legacy";
import { localDateISO, timestampToDate } from "./dates";
import { libraryAssetKey, localDayWindow, type DebugPhotoRef } from "./debugUpload";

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
  const resolved = await resolvePhotoUri(photo);
  const qualities = [DEBUG_CASE_LIMITS.jpegQuality, 0.5, 0.35];
  let bytes = new Uint8Array();
  for (const quality of qualities) {
    bytes = await resizeDebugJpeg(resolved.uri, quality);
    if (bytes.byteLength > 0 && bytes.byteLength <= DEBUG_CASE_LIMITS.jpegTargetBytes) break;
  }
  if (bytes.byteLength === 0) throw new Error("This photo could not be read.");
  if (bytes.byteLength > DEBUG_CASE_LIMITS.photoMaxBytes) throw new Error("This photo is still too large to upload.");
  return { bytes, filename: resolved.filename || photo.filename || "photo.jpg" };
}

async function resolvePhotoUri(photo: DebugPhotoRef): Promise<{ uri: string; filename: string | null }> {
  if (photo.assetId.startsWith("file://")) return { uri: photo.assetId, filename: photo.filename };
  try {
    const info = await getAssetInfoAsync(photo.assetId, { shouldDownloadFromNetwork: true });
    const uri = info.localUri || info.uri;
    if (uri) return { uri, filename: info.filename || photo.filename };
  } catch {
    // The stored file is the fallback when the library cannot download this asset.
  }
  const fallback = photo.metadata.fallbackUri;
  if (typeof fallback === "string" && fallback.length > 0) return { uri: fallback, filename: photo.filename };
  throw new Error("This photo is not on this phone.");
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
