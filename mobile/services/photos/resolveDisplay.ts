import { Asset } from "expo-media-library";
import { getAssetInfoAsync } from "expo-media-library/legacy";
import { File, Paths } from "expo-file-system";
import type { PhotoUrlResponse } from "@fitlogr/shared";
import { OfflineError, api, apiBaseUrl } from "../api";
import { healMealPhotoFile, loadMealPhotoAssets, openFitlogrDatabase } from "../db";
import { copyMealThumb } from "../engine/thumbs";
import { readSession } from "../session";
import { prepareMealImage } from "./prepare";
import {
  resolveMealPhoto,
  type DisplayPhoto,
  type PhotoQuery,
  type PhotoResolveDeps,
} from "./displayUri";

export function currentDocumentDirectory(): string | null {
  try {
    const uri = Paths.document.uri;
    return typeof uri === "string" && uri.length > 0 ? uri : null;
  } catch {
    return null;
  }
}

export function storedFileExists(uri: string): boolean {
  if (!uri.startsWith("file://")) return false;
  try {
    return new File(uri).exists;
  } catch {
    return false;
  }
}

function fileUri(value: unknown): string | null {
  return typeof value === "string" && value.startsWith("file://") ? value : null;
}

function libraryAttempts(assetId: string): string[] {
  const attempts = [assetId];
  if (assetId.startsWith("ph://")) attempts.push(assetId.slice("ph://".length));
  else if (!assetId.startsWith("content://")) attempts.push(`ph://${assetId}`);
  return [...new Set(attempts.filter((id) => id.length > 0))];
}

/**
 * Resolves a Photos library id to a local file.
 * `getAssetInfoAsync` from the legacy API is what still accepts `shouldDownloadFromNetwork`
 * (SDK 58's root export throws). `Asset.getUri()` downloads an iCloud original when that info
 * call has no `localUri`.
 */
export async function resolveLibraryFile(assetId: string): Promise<string | null> {
  for (const id of libraryAttempts(assetId)) {
    try {
      const info = await getAssetInfoAsync(id, { shouldDownloadFromNetwork: true });
      const local = fileUri(info.localUri) ?? fileUri(info.uri);
      if (local) return local;
    } catch {
      // Try the other id form, then the class API.
    }
    try {
      const uri = await new Asset(id).getUri();
      const local = fileUri(uri);
      if (local) return local;
    } catch {
      // This id form is not in the library.
    }
  }
  try {
    const prepared = await prepareMealImage(assetId);
    return fileUri(prepared.uri);
  } catch {
    return null;
  }
}

async function runtimeDeps(note: { current: string | null }): Promise<PhotoResolveDeps> {
  let accessToken: string | null = null;
  try {
    accessToken = (await readSession()).accessToken;
  } catch {
    accessToken = null;
  }
  return {
    documentDirectory: currentDocumentDirectory(),
    exists: storedFileExists,
    loadAssets: async (query) => loadMealPhotoAssets(await openFitlogrDatabase(), query),
    resolveLibrary: resolveLibraryFile,
    persistThumb: (source, mealId, variant) => copyMealThumb(source, mealId, variant),
    heal: async (heal) => {
      await healMealPhotoFile(await openFitlogrDatabase(), heal);
    },
    remoteUrl: async (photoId) => {
      try {
        const body = await api.send<PhotoUrlResponse>("GET", `/photos/${photoId}/url`);
        if (body.status !== "ok" || !body.url) return null;
        const parsed = body.expires_at ? Date.parse(body.expires_at) : Number.NaN;
        return { url: body.url, expiresAt: Number.isFinite(parsed) ? parsed : Date.now() + 20 * 60 * 1000 };
      } catch (error) {
        note.current = error instanceof OfflineError ? "Photo unavailable offline" : "Photo unavailable";
        return null;
      }
    },
    apiBase: apiBaseUrl(),
    accessToken,
  };
}

export async function resolveMealPhotoForView(query: PhotoQuery): Promise<{ photo: DisplayPhoto | null; note: string | null }> {
  const note = { current: null as string | null };
  const photo = await resolveMealPhoto(query, await runtimeDeps(note));
  return { photo, note: photo ? null : note.current };
}

export function resolveMealPhotoNow(query: PhotoQuery): Promise<DisplayPhoto | null> {
  return resolveMealPhotoForView(query).then((result) => result.photo);
}

export interface PrimeMeal {
  id: string;
  photoId?: string | null;
  photoIds?: readonly string[] | null;
  photoUrls?: readonly string[] | null;
  localDate?: string | null;
  eatenAt?: string | null;
}

function primeQueries(meal: PrimeMeal): PhotoQuery[] {
  const ids = (meal.photoIds ?? []).filter((id) => id.length > 0);
  const photoIds = ids.length > 0 ? ids : meal.photoId ? [meal.photoId] : [];
  if (photoIds.length === 0) {
    return meal.photoUrls && meal.photoUrls.length > 0
      ? [{ mealId: meal.id, localDate: meal.localDate, eatenAt: meal.eatenAt, photoUrls: meal.photoUrls }]
      : [];
  }
  return photoIds.map((photoId) => {
    const index = ids.indexOf(photoId);
    const url = index >= 0 ? meal.photoUrls?.[index] : undefined;
    return {
      photoId,
      mealId: meal.id,
      localDate: meal.localDate,
      eatenAt: meal.eatenAt,
      photoUrls: url ? [url] : [],
    };
  });
}

/** Resolves every photo on the day before the list paints, so the first frame is the picture. */
export async function primeMealPhotos(meals: readonly PrimeMeal[]): Promise<void> {
  const queries = meals.flatMap(primeQueries);
  await Promise.all(queries.map((query) => resolveMealPhotoNow(query).catch(() => null)));
}
