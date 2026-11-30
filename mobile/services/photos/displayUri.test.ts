import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  PHOTO_ASSET_MATCH_WINDOW_MS,
  forgetResolvedUri,
  imageHeaders,
  mealPhotoCacheKey,
  peekResolvedUri,
  rankPhotoAssets,
  remapSandboxFileUri,
  rememberResolvedUri,
  resetPhotoDisplayCache,
  resolveMealPhoto,
  resolveStoredPhotoUri,
  samePhotoUrls,
  stablePhotoUrls,
  synchronousMealPhotoUri,
  toStoredPhotoUri,
  withHealedPhotoUrl,
  type PhotoResolveDeps,
  type StoredPhotoAsset,
} from "./displayUri";

const DOCS = "file:///var/mobile/Containers/Data/Application/11111111-1111-4111-8111-111111111111/Documents/";
const OLD = "file:///var/mobile/Containers/Data/Application/22222222-2222-4222-8222-222222222222";
const NOW = 1_700_000_000_000;

function asset(patch: Partial<StoredPhotoAsset> & Pick<StoredPhotoAsset, "localAssetId">): StoredPhotoAsset {
  return {
    uri: null,
    thumbUri: null,
    remotePhotoId: null,
    mealId: null,
    capturedAt: null,
    captureDate: null,
    ...patch,
  };
}

function harness(existing: Set<string>, patch: Partial<PhotoResolveDeps> = {}): PhotoResolveDeps {
  return {
    documentDirectory: DOCS,
    exists: (uri) => existing.has(uri),
    loadAssets: async () => [],
    resolveLibrary: async () => null,
    persistThumb: async () => null,
    heal: async () => undefined,
    remoteUrl: async () => null,
    apiBase: "https://fitlogr.com/api",
    accessToken: "tok",
    now: NOW,
    ...patch,
  };
}

beforeEach(() => {
  resetPhotoDisplayCache();
});

describe("sandbox path remapping", () => {
  it("moves a Documents file from the previous iOS container onto the current one", () => {
    const stored = `${OLD}/Documents/meal-thumbs/meal-1.jpg`;
    expect(remapSandboxFileUri(stored, DOCS)).toBe(`${DOCS}meal-thumbs/meal-1.jpg`);
  });

  it("moves a Caches file onto the current container without pretending it lives in Documents", () => {
    const stored = `${OLD}/Library/Caches/ImageManipulator/x.jpg`;
    expect(remapSandboxFileUri(stored, DOCS)).toBe(
      "file:///var/mobile/Containers/Data/Application/11111111-1111-4111-8111-111111111111/Library/Caches/ImageManipulator/x.jpg",
    );
  });

  it("expands a relative meal-thumbs path and leaves http URLs alone", () => {
    expect(resolveStoredPhotoUri("meal-thumbs/meal-1.jpg", DOCS)).toBe(`${DOCS}meal-thumbs/meal-1.jpg`);
    expect(remapSandboxFileUri("https://lh3.googleusercontent.com/abc", DOCS)).toBe("https://lh3.googleusercontent.com/abc");
    expect(toStoredPhotoUri(`${DOCS}meal-thumbs/meal-1.jpg`, DOCS)).toBe("meal-thumbs/meal-1.jpg");
  });

  it("accepts the /private/var alias of the same file", async () => {
    const existing = new Set([`file:///private/var/${DOCS.slice("file:///var/".length)}meal-thumbs/meal-1.jpg`]);
    const photo = await resolveMealPhoto(
      { photoId: "p1", mealId: "m1", photoUrls: [`${DOCS}meal-thumbs/meal-1.jpg`] },
      harness(existing),
    );
    expect(photo?.uri).toBe(`file:///private/var/${DOCS.slice("file:///var/".length)}meal-thumbs/meal-1.jpg`);
  });
});

describe("which local asset can heal a meal", () => {
  const eatenAt = "2026-11-29T19:00:00.000Z";

  it("prefers the remote photo id, then the meal, then a close capture on that day", () => {
    const rows = [
      asset({
        localAssetId: "ph://far",
        captureDate: "2026-11-29",
        capturedAt: "2026-11-29T21:30:00.000Z",
      }),
      asset({
        localAssetId: "ph://other-meal",
        mealId: "meal-other",
        captureDate: "2026-11-29",
        capturedAt: eatenAt,
      }),
      asset({
        localAssetId: "ph://close",
        captureDate: "2026-11-29",
        capturedAt: "2026-11-29T19:10:00.000Z",
      }),
      asset({
        localAssetId: "ph://meal",
        mealId: "meal-1",
        remotePhotoId: "photo-other",
        captureDate: "2026-11-29",
        capturedAt: eatenAt,
      }),
      asset({
        localAssetId: "ph://exact",
        remotePhotoId: "photo-1",
        uri: `${OLD}/Library/Caches/ImageManipulator/dead.jpg`,
      }),
    ];
    expect(rankPhotoAssets(rows, { photoId: "photo-1", mealId: "meal-1", localDate: "2026-11-29", eatenAt }).map((row) => row.localAssetId)).toEqual([
      "ph://exact",
      "ph://meal",
      "ph://close",
    ]);
    expect(PHOTO_ASSET_MATCH_WINDOW_MS).toBe(15 * 60 * 1000);
  });

  it("replaces only the URL for the photo that was recovered", () => {
    expect(withHealedPhotoUrl(["photo-eye", "photo-top"], ["file://eye.jpg", "file://top.jpg"], "photo-top", "meal-thumbs/top.jpg")).toEqual([
      "file://eye.jpg",
      "meal-thumbs/top.jpg",
    ]);
  });
});

describe("in-memory resolved URI cache", () => {
  it("returns a cached URI on the first call without touching the disk", () => {
    const uri = `${DOCS}meal-thumbs/a.jpg`;
    rememberResolvedUri(mealPhotoCacheKey({ photoId: "p1" }), uri, { headers: { Authorization: "Bearer tok" } });
    const exists = vi.fn(() => false);
    const hit = synchronousMealPhotoUri({ photoId: "p1", documentDirectory: DOCS, exists, now: NOW });
    expect(hit).toEqual({ uri, headers: { Authorization: "Bearer tok" } });
    expect(exists).not.toHaveBeenCalled();
    expect(peekResolvedUri("photo:p1", NOW)?.uri).toBe(uri);
  });

  it("serves the second resolve from memory and does not load assets again", async () => {
    const existing = new Set<string>();
    let loads = 0;
    const deps = harness(existing, {
      loadAssets: async () => {
        loads += 1;
        return [asset({ localAssetId: "ph://lib", remotePhotoId: "p1", mealId: "m1" })];
      },
      resolveLibrary: async () => "file:///tmp/export.jpg",
      persistThumb: async () => {
        const dest = `${DOCS}meal-thumbs/m1.jpg`;
        existing.add(dest);
        return dest;
      },
    });
    const first = await resolveMealPhoto({ photoId: "p1", mealId: "m1" }, deps);
    const second = await resolveMealPhoto({ photoId: "p1", mealId: "m1" }, deps);
    expect(first?.uri).toBe(`${DOCS}meal-thumbs/m1.jpg`);
    expect(second).toEqual(first);
    expect(loads).toBe(1);
  });

  it("shares one in-flight resolve across overlapping callers", async () => {
    let loads = 0;
    let release: (rows: StoredPhotoAsset[]) => void = () => undefined;
    const gate = new Promise<StoredPhotoAsset[]>((resolve) => {
      release = resolve;
    });
    const deps = harness(new Set(), {
      loadAssets: () => {
        loads += 1;
        return gate;
      },
      remoteUrl: async () => ({ url: "https://lh3.googleusercontent.com/signed", expiresAt: NOW + 60_000 }),
    });
    const query = { photoId: "p1", mealId: "m1" };
    const pending = Promise.all([resolveMealPhoto(query, deps), resolveMealPhoto(query, deps)]);
    release([]);
    const [left, right] = await pending;
    expect(left?.uri).toBe("https://lh3.googleusercontent.com/signed");
    expect(right).toEqual(left);
    expect(loads).toBe(1);
  });
});

describe("array reference stability", () => {
  it("keeps the previous array when the URLs are the same values", () => {
    const previous = ["file://a.jpg", "file://b.jpg"];
    const next = ["file://a.jpg", "file://b.jpg"];
    expect(previous).not.toBe(next);
    expect(samePhotoUrls(previous, next)).toBe(true);
    expect(stablePhotoUrls(previous, next)).toBe(previous);
    expect(stablePhotoUrls(previous, ["file://a.jpg"])).toEqual(["file://a.jpg"]);
    expect(stablePhotoUrls(previous, ["file://a.jpg"])).not.toBe(previous);
  });
});

describe("photo URI fallback chain", () => {
  it("paints a live http(s) URL immediately and adds an auth header only for the fitlogr API", () => {
    const api = synchronousMealPhotoUri({
      photoId: "p1",
      photoUrls: ["https://fitlogr.com/api/photos/p1/file"],
      apiBase: "https://fitlogr.com/api",
      accessToken: "tok",
    });
    expect(api).toEqual({
      uri: "https://fitlogr.com/api/photos/p1/file",
      headers: { Authorization: "Bearer tok" },
    });
    expect(imageHeaders("https://lh3.googleusercontent.com/abc", "https://fitlogr.com/api", "tok")).toBeUndefined();
    const google = synchronousMealPhotoUri({ photoId: "p1", photoUrls: ["https://lh3.googleusercontent.com/abc"] });
    expect(google).toEqual({ uri: "https://lh3.googleusercontent.com/abc" });
  });

  it("re-anchors a stale Documents file and heals that relative path into storage", async () => {
    const live = `${DOCS}meal-thumbs/meal-1.jpg`;
    const existing = new Set([live]);
    const heal = vi.fn(async () => undefined);
    const resolveLibrary = vi.fn(async () => null);
    const photo = await resolveMealPhoto(
      {
        photoId: "photo-1",
        mealId: "meal-1",
        photoUrls: [`${OLD}/Documents/meal-thumbs/meal-1.jpg`],
      },
      harness(existing, { heal, resolveLibrary }),
    );
    expect(photo?.uri).toBe(live);
    expect(resolveLibrary).not.toHaveBeenCalled();
    expect(heal).toHaveBeenCalledWith({
      localAssetId: null,
      mealId: "meal-1",
      photoId: "photo-1",
      storedUri: "meal-thumbs/meal-1.jpg",
    });
  });

  it("skips a dead cache file and resolves the library asset saved on that meal", async () => {
    const existing = new Set<string>();
    const sibling = `${DOCS}meal-thumbs/sibling.jpg`;
    existing.add(sibling);
    const heal = vi.fn(async () => undefined);
    const resolveLibrary = vi.fn(async (id: string) => (id === "ph://exact" ? "file:///tmp/export.jpg" : null));
    const photo = await resolveMealPhoto(
      {
        photoId: "photo-1",
        mealId: "meal-1",
        localDate: "2026-11-29",
        eatenAt: "2026-11-29T19:00:00.000Z",
        photoUrls: [`${OLD}/Library/Caches/ImageManipulator/dead.jpg`],
      },
      harness(existing, {
        heal,
        resolveLibrary,
        loadAssets: async () => [
          asset({
            localAssetId: "ph://exact",
            remotePhotoId: "photo-1",
            mealId: "meal-1",
            uri: `${OLD}/Library/Caches/ImageManipulator/dead.jpg`,
          }),
          asset({
            localAssetId: "ph://sibling",
            mealId: "meal-1",
            thumbUri: sibling,
          }),
        ],
        persistThumb: async (_source, _mealId, variant) => {
          expect(variant).toBe("ph://exact");
          const dest = `${DOCS}meal-thumbs/exact.jpg`;
          existing.add(dest);
          return dest;
        },
      }),
    );
    expect(photo?.uri).toBe(`${DOCS}meal-thumbs/exact.jpg`);
    expect(heal).toHaveBeenCalledWith(expect.objectContaining({ localAssetId: "ph://exact", storedUri: "meal-thumbs/exact.jpg" }));
  });

  it("uses a same-day library asset when the meal row has no photo id match", async () => {
    const existing = new Set<string>();
    const photo = await resolveMealPhoto(
      { mealId: "meal-1", localDate: "2026-11-29", eatenAt: "2026-11-29T19:00:00.000Z", photoUrls: [] },
      harness(existing, {
        loadAssets: async () => [
          asset({
            localAssetId: "ph://close",
            captureDate: "2026-11-29",
            capturedAt: "2026-11-29T19:04:00.000Z",
          }),
        ],
        resolveLibrary: async () => "file:///tmp/close.jpg",
        persistThumb: async () => {
          const dest = `${DOCS}meal-thumbs/close.jpg`;
          existing.add(dest);
          return dest;
        },
      }),
    );
    expect(photo?.uri).toBe(`${DOCS}meal-thumbs/close.jpg`);
  });

  it("does not heal a thumbnail that is already stored as a relative path", async () => {
    const live = `${DOCS}meal-thumbs/m1.jpg`;
    const heal = vi.fn(async () => undefined);
    const photo = await resolveMealPhoto(
      { photoId: "p1", mealId: "m1", photoUrls: ["meal-thumbs/m1.jpg"] },
      harness(new Set([live]), {
        heal,
        loadAssets: async () => [asset({ localAssetId: "ph://lib", remotePhotoId: "p1", mealId: "m1", thumbUri: "meal-thumbs/m1.jpg" })],
      }),
    );
    expect(photo?.uri).toBe(live);
    expect(heal).not.toHaveBeenCalled();
  });

  it("falls through a URI that already failed to decode", async () => {
    const cache = `${DOCS.replace("/Documents/", "/Library/Caches/")}dead.jpg`;
    const existing = new Set([cache]);
    const photo = await resolveMealPhoto(
      { photoId: "p1", mealId: "m1", photoUrls: [cache], reject: [cache] },
      harness(existing, {
        loadAssets: async () => [asset({ localAssetId: "ph://lib", remotePhotoId: "p1", mealId: "m1", uri: cache })],
        resolveLibrary: async () => "file:///tmp/from-library.jpg",
        persistThumb: async () => {
          const dest = `${DOCS}meal-thumbs/m1.jpg`;
          existing.add(dest);
          return dest;
        },
      }),
    );
    expect(photo?.uri).toBe(`${DOCS}meal-thumbs/m1.jpg`);
    forgetResolvedUri("photo:p1");
  });

  it("uses a signed remote URL when nothing on the phone can be opened", async () => {
    let calls = 0;
    const remote = async () => {
      calls += 1;
      return { url: "https://lh3.googleusercontent.com/signed", expiresAt: NOW + 1_000 };
    };
    const first = await resolveMealPhoto({ photoId: "p1" }, harness(new Set(), { remoteUrl: remote }));
    const cached = await resolveMealPhoto({ photoId: "p1" }, harness(new Set(), { remoteUrl: remote, now: NOW + 500 }));
    const expired = await resolveMealPhoto({ photoId: "p1" }, harness(new Set(), { remoteUrl: remote, now: NOW + 1_000 }));
    expect(first).toEqual({ uri: "https://lh3.googleusercontent.com/signed" });
    expect(cached?.uri).toBe(first?.uri);
    expect(expired?.uri).toBe(first?.uri);
    expect(calls).toBe(2);
  });
});
