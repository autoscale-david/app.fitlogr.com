/**
 * Turns a stored meal photo into something `<Image>` can paint on the first frame.
 *
 * Paths saved by an older install are absolute (`file:///var/mobile/Containers/Data/Application/<UUID>/...`).
 * A new native build keeps the Documents files and the photo library, but the container UUID and
 * anything under Caches/ or tmp/ are no longer valid. Display URIs are therefore either
 * `meal-thumbs/...` relative to the current Documents directory, or an http(s) URL.
 */

export const PHOTO_ASSET_MATCH_WINDOW_MS = 15 * 60 * 1000;

export interface StoredPhotoAsset {
  localAssetId: string;
  uri: string | null;
  thumbUri: string | null;
  remotePhotoId: string | null;
  mealId: string | null;
  capturedAt: string | null;
  captureDate: string | null;
}

export interface PhotoQuery {
  photoId?: string | null;
  mealId?: string | null;
  localDate?: string | null;
  eatenAt?: string | null;
  photoUrls?: readonly string[] | null;
  /** URIs that already failed to decode. They are skipped once so a dead file can fall through. */
  reject?: readonly string[] | null;
  /** Local library id. Used only so two photos without a meal or server id do not share one cache entry. */
  assetId?: string | null;
}

export interface DisplayPhoto {
  uri: string;
  headers?: Record<string, string>;
}

export interface PhotoHeal {
  localAssetId: string | null;
  mealId: string | null;
  photoId: string | null;
  storedUri: string;
}

export interface PhotoResolveDeps {
  documentDirectory: string | null;
  exists: (uri: string) => boolean;
  loadAssets: (query: PhotoQuery) => Promise<StoredPhotoAsset[]>;
  /** `ph://` or `content://` id → a local `file://` URI. Downloads from iCloud when it has to. */
  resolveLibrary: (assetId: string) => Promise<string | null>;
  /** Copies a decoded file into Documents/meal-thumbs and returns that absolute URI. */
  persistThumb: (sourceUri: string, mealId: string, variant: string) => Promise<string | null>;
  heal: (heal: PhotoHeal) => Promise<void>;
  remoteUrl: (photoId: string) => Promise<{ url: string; expiresAt: number } | null>;
  apiBase?: string;
  accessToken?: string | null;
  now?: number;
}

interface CacheEntry {
  uri: string;
  expiresAt: number | null;
  headers?: Record<string, string>;
}

const resolved = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<DisplayPhoto | null>>();

export function resetPhotoDisplayCache(): void {
  resolved.clear();
  inflight.clear();
}

export function mealPhotoCacheKey(input: { photoId?: string | null; mealId?: string | null; assetId?: string | null }): string {
  const photo = input.photoId?.trim() ?? "";
  if (photo) return `photo:${photo}`;
  const meal = input.mealId?.trim() ?? "";
  if (meal) return `meal:${meal}`;
  const asset = input.assetId?.trim() ?? "";
  return asset ? `asset:${asset}` : "";
}

export function rememberResolvedUri(
  key: string,
  uri: string,
  options?: { expiresAt?: number | null; headers?: Record<string, string> },
): void {
  if (!key || !uri) return;
  const entry: CacheEntry = { uri, expiresAt: options?.expiresAt ?? null };
  if (options?.headers) entry.headers = options.headers;
  resolved.set(key, entry);
}

export function peekResolvedUri(key: string, now = Date.now()): DisplayPhoto | null {
  if (!key) return null;
  const hit = resolved.get(key);
  if (!hit) return null;
  if (hit.expiresAt != null && hit.expiresAt <= now) {
    resolved.delete(key);
    return null;
  }
  return hit.headers ? { uri: hit.uri, headers: hit.headers } : { uri: hit.uri };
}

export function forgetResolvedUri(key: string): void {
  if (key) resolved.delete(key);
}

export function samePhotoUrls(left: readonly string[] | null | undefined, right: readonly string[] | null | undefined): boolean {
  const a = left ?? [];
  const b = right ?? [];
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

/** Keeps the previous array object when the URLs did not change, so a render does not reset image state. */
export function stablePhotoUrls(previous: readonly string[], next: readonly string[] | null | undefined): readonly string[] {
  const incoming = next ?? [];
  return samePhotoUrls(previous, incoming) ? previous : incoming;
}

export function isHttpUri(uri: string | null | undefined): uri is `http://${string}` | `https://${string}` {
  return typeof uri === "string" && (uri.startsWith("https://") || uri.startsWith("http://"));
}

export function isFileUri(uri: string | null | undefined): uri is `file://${string}` {
  return typeof uri === "string" && uri.startsWith("file://");
}

export function isDurablePhotoUri(uri: string | null | undefined): boolean {
  if (!uri) return false;
  if (uri.startsWith("meal-thumbs/")) return true;
  return uri.includes("/Documents/") && uri.includes("/meal-thumbs/");
}

/** `ph://…` on iOS, `content://…` on Android, or a bare Photos local identifier. */
export function libraryAssetId(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed || isHttpUri(trimmed) || isFileUri(trimmed) || trimmed.startsWith("meal-thumbs/")) return null;
  if (trimmed.startsWith("ph://") || trimmed.startsWith("content://")) return trimmed;
  if (/^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}(?:\/L\d+\/\d+)?$/.test(trimmed)) {
    return `ph://${trimmed}`;
  }
  return null;
}

export function isFitlogrApiUrl(uri: string, apiBase: string | null | undefined): boolean {
  if (!apiBase || !isHttpUri(uri)) return false;
  try {
    const url = new URL(uri);
    const base = new URL(apiBase);
    const prefix = base.pathname === "/" ? "" : base.pathname.replace(/\/$/, "");
    return url.origin === base.origin && (prefix === "" || url.pathname === prefix || url.pathname.startsWith(`${prefix}/`));
  } catch {
    return false;
  }
}

export function imageHeaders(uri: string, apiBase: string | null | undefined, accessToken: string | null | undefined): Record<string, string> | undefined {
  if (!accessToken || !isFitlogrApiUrl(uri, apiBase)) return undefined;
  return { Authorization: `Bearer ${accessToken}` };
}

function joinDocument(directory: string, relative: string): string {
  const base = directory.endsWith("/") ? directory : `${directory}/`;
  return base + relative.replace(/^\//, "");
}

function containerRoot(documentDirectory: string): string | null {
  const marker = "/Documents";
  const index = documentDirectory.indexOf(marker);
  if (index < 0) return null;
  return documentDirectory.slice(0, index);
}

/**
 * Re-anchors a file saved under an old iOS sandbox container onto the current Documents directory.
 * `meal-thumbs/...` is already relative and only needs the current directory prefix.
 */
export function remapSandboxFileUri(uri: string, documentDirectory: string | null): string {
  if (!uri) return uri;
  if (uri.startsWith("meal-thumbs/") || uri.startsWith("./meal-thumbs/")) {
    if (!documentDirectory) return uri;
    return joinDocument(documentDirectory, uri.replace(/^\.\//, ""));
  }
  if (!documentDirectory || !uri.startsWith("file://")) return uri;
  const root = containerRoot(documentDirectory);
  if (!root) return uri;
  const documentsAt = uri.indexOf("/Documents/");
  if (documentsAt >= 0) return root + uri.slice(documentsAt);
  const cachesAt = uri.indexOf("/Library/Caches/");
  if (cachesAt >= 0) return root + uri.slice(cachesAt);
  const tmpAt = uri.indexOf("/tmp/");
  if (tmpAt >= 0) return root + uri.slice(tmpAt);
  return uri;
}

export function resolveStoredPhotoUri(stored: string | null | undefined, documentDirectory: string | null): string | null {
  if (!stored) return null;
  const trimmed = stored.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("meal-thumbs/") || trimmed.startsWith("./meal-thumbs/")) {
    return documentDirectory ? remapSandboxFileUri(trimmed, documentDirectory) : null;
  }
  if (isHttpUri(trimmed)) return trimmed;
  if (isFileUri(trimmed)) return remapSandboxFileUri(trimmed, documentDirectory);
  return libraryAssetId(trimmed) ?? trimmed;
}

/** Persists a Documents thumbnail as `meal-thumbs/...` so the next container UUID still finds it. */
export function toStoredPhotoUri(absoluteUri: string, documentDirectory: string | null): string {
  const resolved = resolveStoredPhotoUri(absoluteUri, documentDirectory) ?? absoluteUri;
  const marker = "/Documents/";
  const index = resolved.indexOf(marker);
  if (index < 0) return resolved;
  const relative = resolved.slice(index + marker.length);
  return relative.startsWith("meal-thumbs/") ? relative : resolved;
}

function togglePrivateVar(uri: string): string | null {
  if (uri.startsWith("file:///private/var/")) return `file:///var/${uri.slice("file:///private/var/".length)}`;
  if (uri.startsWith("file:///var/")) return `file:///private/var/${uri.slice("file:///var/".length)}`;
  return null;
}

/** Absolute file URIs to try for a stored meal thumb, including `meal-thumbs/...` under Documents. */
export function storedPhotoReadAttempts(sources: readonly (string | null | undefined)[], documentDirectory: string | null): string[] {
  const attempts: string[] = [];
  for (const source of sources) {
    if (typeof source !== "string" || source.length === 0) continue;
    for (const uri of fileAttempts(source, documentDirectory)) {
      if (!attempts.includes(uri)) attempts.push(uri);
    }
  }
  return attempts;
}

function fileAttempts(stored: string, documentDirectory: string | null): string[] {
  const attempts: string[] = [];
  const push = (uri: string | null | undefined) => {
    if (!uri || attempts.includes(uri)) return;
    attempts.push(uri);
  };
  const resolved = resolveStoredPhotoUri(stored, documentDirectory);
  push(resolved);
  if (isFileUri(stored)) push(stored);
  for (const uri of [...attempts]) push(togglePrivateVar(uri));
  return attempts;
}

export function withHealedPhotoUrl(
  photoIds: readonly string[],
  photoUrls: readonly string[],
  photoId: string,
  storedUri: string,
): string[] {
  const ids = photoIds.filter((id) => id.length > 0);
  const urls = [...photoUrls];
  const index = ids.indexOf(photoId);
  if (index >= 0) {
    while (urls.length < index) urls.push("");
    urls[index] = storedUri;
    return urls;
  }
  if (ids.length === 0) return [storedUri];
  return urls.length > 0 ? urls : [storedUri];
}

export function rankPhotoAssets(rows: readonly StoredPhotoAsset[], query: PhotoQuery, windowMs = PHOTO_ASSET_MATCH_WINDOW_MS): StoredPhotoAsset[] {
  const photoId = query.photoId?.trim() || null;
  const mealId = query.mealId?.trim() || null;
  const day = query.localDate?.slice(0, 10) || null;
  const eatenMs = query.eatenAt ? Date.parse(query.eatenAt) : Number.NaN;
  const seen = new Set<string>();
  const ranked: StoredPhotoAsset[] = [];
  const push = (row: StoredPhotoAsset) => {
    if (seen.has(row.localAssetId)) return;
    seen.add(row.localAssetId);
    ranked.push(row);
  };
  const closest = (row: StoredPhotoAsset) => {
    const captured = row.capturedAt ? Date.parse(row.capturedAt) : Number.NaN;
    return Number.isFinite(captured) && Number.isFinite(eatenMs) ? Math.abs(captured - eatenMs) : Number.POSITIVE_INFINITY;
  };
  if (photoId) {
    rows
      .filter((row) => row.remotePhotoId === photoId)
      .sort((left, right) => closest(left) - closest(right))
      .forEach(push);
  }
  if (mealId) {
    rows
      .filter((row) => row.mealId === mealId)
      .sort((left, right) => closest(left) - closest(right))
      .forEach(push);
  }
  if (day && Number.isFinite(eatenMs)) {
    rows
      .filter((row) => {
        if ((row.captureDate ?? "").slice(0, 10) !== day) return false;
        if (row.mealId && row.mealId !== mealId) return false;
        const captured = row.capturedAt ? Date.parse(row.capturedAt) : Number.NaN;
        return Number.isFinite(captured) && Math.abs(captured - eatenMs) <= windowMs;
      })
      .sort((left, right) => closest(left) - closest(right))
      .forEach(push);
  }
  return ranked;
}

function rejected(uri: string, query: PhotoQuery, documentDirectory: string | null): boolean {
  const blocked = query.reject ?? [];
  if (blocked.length === 0) return false;
  const forms = new Set<string>();
  for (const item of blocked) {
    forms.add(item);
    const resolved = resolveStoredPhotoUri(item, documentDirectory);
    if (resolved) forms.add(resolved);
    const toggled = togglePrivateVar(item);
    if (toggled) forms.add(toggled);
  }
  if (forms.has(uri)) return true;
  const resolved = resolveStoredPhotoUri(uri, documentDirectory);
  return resolved != null && forms.has(resolved);
}

function present(
  uri: string,
  deps: { apiBase?: string | null; accessToken?: string | null },
  headers?: Record<string, string>,
): DisplayPhoto {
  const resolved = headers ?? imageHeaders(uri, deps.apiBase, deps.accessToken);
  return resolved ? { uri, headers: resolved } : { uri };
}

/**
 * Frame-0 URI. A memory-cache hit returns immediately. Live `file://` and `http(s)://` URLs do too.
 * `ph://` is never returned here — `<Image>` cannot paint it.
 */
export function synchronousMealPhotoUri(
  input: PhotoQuery & {
    documentDirectory?: string | null;
    exists?: (uri: string) => boolean;
    now?: number;
    apiBase?: string | null;
    accessToken?: string | null;
  },
): DisplayPhoto | null {
  const now = input.now ?? Date.now();
  const key = mealPhotoCacheKey(input);
  const cached = peekResolvedUri(key, now);
  if (cached && !rejected(cached.uri, input, input.documentDirectory ?? null)) return cached;
  const directory = input.documentDirectory ?? null;
  for (const raw of input.photoUrls ?? []) {
    if (!raw || rejected(raw, input, directory)) continue;
    if (isHttpUri(raw)) return present(raw, input);
    for (const attempt of fileAttempts(raw, directory)) {
      if (!isFileUri(attempt) || rejected(attempt, input, directory)) continue;
      if (!input.exists || input.exists(attempt)) return present(attempt, input);
    }
  }
  return null;
}

function liveFile(stored: string | null | undefined, deps: PhotoResolveDeps, query: PhotoQuery): string | null {
  if (!stored) return null;
  const directory = deps.documentDirectory;
  if (rejected(stored, query, directory)) return null;
  if (isHttpUri(stored)) return stored;
  for (const attempt of fileAttempts(stored, directory)) {
    if (rejected(attempt, query, directory)) continue;
    if (isHttpUri(attempt)) return attempt;
    if (isFileUri(attempt) && deps.exists(attempt)) return attempt;
  }
  return null;
}

function libraryIdsOf(asset: StoredPhotoAsset | undefined, extras: readonly string[]): string[] {
  const ids: string[] = [];
  const push = (value: string | null | undefined) => {
    const id = libraryAssetId(value);
    if (id && !ids.includes(id)) ids.push(id);
  };
  push(asset?.localAssetId);
  push(asset?.uri);
  push(asset?.thumbUri);
  for (const extra of extras) push(extra);
  return ids;
}

async function healIfNeeded(storedUri: string, asset: StoredPhotoAsset | null, query: PhotoQuery, deps: PhotoResolveDeps): Promise<void> {
  if (!storedUri.startsWith("meal-thumbs/")) return;
  const thumbMatches = (asset?.thumbUri ?? "") === storedUri;
  const urls = query.photoUrls ?? [];
  const urlMatches = query.photoId ? urls.includes(storedUri) : urls[0] === storedUri;
  if (thumbMatches && urlMatches) return;
  if (!asset?.localAssetId && !query.mealId) return;
  await deps.heal({
    localAssetId: asset?.localAssetId ?? null,
    mealId: asset?.mealId ?? query.mealId ?? null,
    photoId: query.photoId ?? asset?.remotePhotoId ?? null,
    storedUri,
  });
}

async function adoptFile(uri: string, asset: StoredPhotoAsset | null, query: PhotoQuery, deps: PhotoResolveDeps): Promise<DisplayPhoto | null> {
  let display = uri;
  let stored = toStoredPhotoUri(uri, deps.documentDirectory);
  if (!stored.startsWith("meal-thumbs/")) {
    const mealId = asset?.mealId || query.mealId;
    if (mealId && isFileUri(uri)) {
      const copied = await deps.persistThumb(uri, mealId, asset?.localAssetId || query.photoId || mealId);
      if (copied && deps.exists(copied)) {
        stored = toStoredPhotoUri(copied, deps.documentDirectory);
        const expanded = resolveStoredPhotoUri(stored, deps.documentDirectory);
        display = expanded && deps.exists(expanded) ? expanded : copied;
      }
    }
  } else {
    const expanded = resolveStoredPhotoUri(stored, deps.documentDirectory);
    display = expanded && deps.exists(expanded) ? expanded : uri;
  }
  if (isFileUri(display) && !deps.exists(display)) return null;
  if (rejected(display, query, deps.documentDirectory)) return null;
  await healIfNeeded(stored, asset, query, deps);
  const photo = present(display, deps);
  const key = mealPhotoCacheKey(query);
  if (key) rememberResolvedUri(key, photo.uri, { headers: photo.headers });
  return photo;
}

async function adoptLibrary(asset: StoredPhotoAsset | undefined, extras: readonly string[], query: PhotoQuery, deps: PhotoResolveDeps): Promise<DisplayPhoto | null> {
  for (const id of libraryIdsOf(asset, extras)) {
    if (rejected(id, query, deps.documentDirectory)) continue;
    let local: string | null = null;
    try {
      local = await deps.resolveLibrary(id);
    } catch {
      local = null;
    }
    if (!local || rejected(local, query, deps.documentDirectory)) continue;
    const adopted = await adoptFile(local, asset ?? null, query, deps);
    if (adopted) return adopted;
  }
  return null;
}

async function resolveMealPhotoUncached(query: PhotoQuery, deps: PhotoResolveDeps): Promise<DisplayPhoto | null> {
  const key = mealPhotoCacheKey(query);
  const cached = peekResolvedUri(key, deps.now ?? Date.now());
  if (cached && !rejected(cached.uri, query, deps.documentDirectory)) return cached;

  let assets: StoredPhotoAsset[] = [];
  try {
    assets = await deps.loadAssets(query);
  } catch {
    assets = [];
  }
  const ranked = rankPhotoAssets(assets, query);
  const [primary, ...rest] = ranked;
  const ownUrls = query.photoUrls ?? [];
  const primaryStored = [primary?.thumbUri, primary?.uri, ...ownUrls];
  for (const stored of primaryStored) {
    const live = liveFile(stored, deps, query);
    if (live) {
      const adopted = await adoptFile(live, primary ?? null, query, deps);
      if (adopted) return adopted;
    }
  }
  const fromLibrary = await adoptLibrary(primary, ownUrls, query, deps);
  if (fromLibrary) return fromLibrary;
  for (const asset of rest) {
    for (const stored of [asset.thumbUri, asset.uri]) {
      const live = liveFile(stored, deps, query);
      if (!live) continue;
      const adopted = await adoptFile(live, asset, query, deps);
      if (adopted) return adopted;
    }
    const next = await adoptLibrary(asset, [], query, deps);
    if (next) return next;
  }
  if (query.photoId) {
    let remote: { url: string; expiresAt: number } | null = null;
    try {
      remote = await deps.remoteUrl(query.photoId);
    } catch {
      remote = null;
    }
    if (remote && isHttpUri(remote.url) && !rejected(remote.url, query, deps.documentDirectory)) {
      const photo = present(remote.url, deps);
      if (key) rememberResolvedUri(key, photo.uri, { expiresAt: remote.expiresAt, headers: photo.headers });
      return photo;
    }
  }
  return null;
}

export function resolveMealPhoto(query: PhotoQuery, deps: PhotoResolveDeps): Promise<DisplayPhoto | null> {
  const key = mealPhotoCacheKey(query);
  const flight = `${key}|${(query.reject ?? []).join("|")}`;
  // Only a previous successful resolve is frame-synchronous here. A photo URL still goes through
  // the file / library / heal chain once, then the cache serves every later open.
  if (!query.reject?.length) {
    const cached = peekResolvedUri(key, deps.now ?? Date.now());
    if (cached && !rejected(cached.uri, query, deps.documentDirectory)) return Promise.resolve(cached);
  }
  const pending = inflight.get(flight);
  if (pending) return pending;
  const job = resolveMealPhotoUncached(query, deps).finally(() => {
    if (inflight.get(flight) === job) inflight.delete(flight);
  });
  inflight.set(flight, job);
  return job;
}
