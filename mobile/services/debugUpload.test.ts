import { debugCaseReference } from "@fitlogr/shared";
import { describe, expect, it, vi } from "vitest";
import { localDateISO } from "./dates";
import {
  bytesToBase64,
  collectDebugPhotos,
  finishDebugUpload,
  libraryAssetKey,
  localDayWindow,
  selectGlobalDebugDate,
  storedDebugPhoto,
  uploadConfirmation,
  uploadDebugCase,
  uploadFailureMessage,
  uploadProgressLabel,
  type DebugPhotoRef,
  type DebugUploadClient,
} from "./debugUpload";

const STATUSES = ["pending", "skipped", "ignored", "excluded", "not_a_meal", "meal", "workout", "not_sent", "ignore", "error"];

describe("debug upload formatting", () => {
  it("copies user:date:case_id and confirms it", () => {
    const reference = debugCaseReference("ada@example.com", "2026-11-29", "abc1234567");
    expect(reference).toBe("ada@example.com:2026-11-29:abc1234567");
    const copied: string[] = [];
    expect(finishDebugUpload(reference, (text) => {
      copied.push(text);
      return true;
    })).toBe("Uploaded & copied ada@example.com:2026-11-29:abc1234567");
    expect(copied).toEqual([reference]);
    expect(uploadConfirmation(reference)).toBe(`Uploaded & copied ${reference}`);
    expect(uploadProgressLabel(2, 6)).toBe("Uploading 2/6...");
  });

  it("uses the local calendar day, not a UTC slice", () => {
    const window = localDayWindow("2026-11-29");
    expect(localDateISO(new Date(window.createdAfter))).toBe("2026-11-29");
    expect(localDateISO(new Date(window.createdBefore - 1))).toBe("2026-11-29");
    expect(localDateISO(new Date(window.createdBefore))).toBe("2026-11-30");
    expect(new Date(window.createdAfter).getHours()).toBe(0);
  });

  it("picks the newest active local date, or today when nothing is logged", () => {
    expect(selectGlobalDebugDate([
      { date: "2026-11-28", photos: 4, meals: 0, workouts: 0 },
      { date: "2026-11-30", photos: 0, meals: 0, workouts: 0 },
      { date: "2026-11-29", photos: 0, meals: 1, workouts: 2 },
    ], "2026-11-30")).toBe("2026-11-29");
    expect(selectGlobalDebugDate([], "2026-11-30")).toBe("2026-11-30");
  });
});

describe("un-analyzed debug photos", () => {
  it("keeps every status and adds camera-roll photos that are not in the log", () => {
    const stored = STATUSES.map((status, index) => storedDebugPhoto({
      id: index === 0 ? "ph://ABC/L0/001" : `asset-${status}`,
      aiState: status,
      captureDate: "2026-11-29",
      remotePhotoId: null,
    }, "2026-11-29"));
    const library: DebugPhotoRef[] = [
      { assetId: "ABC", photoId: null, filename: "dup.jpg", localDate: "2026-11-29", status: "unscanned", source: "library", metadata: {} },
      { assetId: "ph://NEW/L0/001", photoId: null, filename: "new.jpg", localDate: "2026-11-29", status: "unscanned", source: "library", metadata: {} },
    ];
    const collected = collectDebugPhotos(stored, library, 40);
    expect(collected.omitted).toBe(0);
    expect(collected.photos.map((photo) => photo.status)).toEqual([...STATUSES, "unscanned"]);
    expect(collected.photos.filter((photo) => libraryAssetKey(photo.assetId) === "ABC")).toHaveLength(1);
    expect(collected.photos.find((photo) => libraryAssetKey(photo.assetId) === "ABC")?.source).toBe("stored");
    expect(collected.photos.some((photo) => photo.assetId === "ph://NEW/L0/001")).toBe(true);
  });

  it("caps the upload and reports how many photos were left out", () => {
    const stored = Array.from({ length: 5 }, (_, index) => storedDebugPhoto({ id: `id-${index}`, aiState: "pending", captureDate: "2026-11-29" }, "2026-11-29"));
    const collected = collectDebugPhotos(stored, [], 3);
    expect(collected.photos).toHaveLength(3);
    expect(collected.omitted).toBe(2);
    expect(collected.photos.every((photo) => photo.status === "pending")).toBe(true);
  });
});

describe("uploadDebugCase", () => {
  it("uploads the photos it can read, records the failure, and returns the server reference", async () => {
    const labels: string[] = [];
    const photos = Array.from({ length: 6 }, (_, index) => photo(`asset-${index}`));
    let payload: Record<string, unknown> | null = null;
    const uploaded: string[] = [];
    const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9);
    const result = await uploadDebugCase({
      localDate: "2026-11-29",
      scope: "day",
      payload: { kind: "fitlogr.debug.day" },
      photos,
      client: {
        onProgress: (label) => labels.push(label),
        readPhoto: async (item) => {
          if (item.assetId === "asset-1") throw new Error("This photo is not on this phone.");
          return { bytes: jpeg, filename: `${item.assetId}.jpg` };
        },
        createCase: async (body) => {
          payload = body.payload;
          expect(body.local_date).toBe("2026-11-29");
          expect(body.scope).toBe("day");
          return {
            case_id: "abc1234567",
            reference: "ada@example.com:2026-11-29:abc1234567",
            expires_at: "2026-12-14T20:00:00.000Z",
          };
        },
        uploadPhoto: async (_caseId, body) => {
          uploaded.push(body.asset_id ?? "");
          expect(body.image_base64).toBe(bytesToBase64(jpeg));
          expect(atob(body.image_base64)).toBe(String.fromCharCode(...jpeg));
        },
      },
    });
    expect(labels).toContain("Uploading 2/6...");
    expect(uploaded).toEqual(["asset-0", "asset-2", "asset-3", "asset-4", "asset-5"]);
    expect(result.reference).toBe("ada@example.com:2026-11-29:abc1234567");
    expect(result.uploaded).toBe(5);
    expect(result.failures).toEqual([{ assetId: "asset-1", error: "This photo is not on this phone." }]);
    const failures = (payload as { photoFailures?: unknown[] } | null)?.photoFailures;
    expect(failures).toHaveLength(1);
  });

  it("does not upload photos when the phone is offline", async () => {
    const uploadPhoto = vi.fn();
    const offline = new Error("You are offline");
    offline.name = "OfflineError";
    await expect(uploadDebugCase({
      localDate: "2026-11-29",
      scope: "event",
      payload: {},
      photos: [photo("asset-0")],
      client: {
        readPhoto: async () => ({ bytes: Uint8Array.of(0xff, 0xd8, 0xff, 0xd9), filename: "a.jpg" }),
        createCase: async () => {
          throw offline;
        },
        uploadPhoto,
      },
    })).rejects.toBe(offline);
    expect(uploadPhoto).not.toHaveBeenCalled();
    expect(uploadFailureMessage(offline)).toBe("You are offline. The debug case was not uploaded.");
    const expired = new Error("Sign in again");
    expired.name = "SessionExpired";
    expect(uploadFailureMessage(expired)).toBe("Sign in again to upload a debug case.");
  });

  it("stops when a photo post fails", async () => {
    const client: DebugUploadClient = {
      readPhoto: async () => ({ bytes: Uint8Array.of(0xff, 0xd8, 0xff, 0xd9), filename: "a.jpg" }),
      createCase: async () => ({ case_id: "abc1234567", reference: "ada@example.com:2026-11-29:abc1234567", expires_at: "2026-12-14T20:00:00.000Z" }),
      uploadPhoto: async () => {
        throw new Error("Photo must be under 650 KB after resizing.");
      },
    };
    await expect(uploadDebugCase({
      localDate: "2026-11-29",
      scope: "event",
      payload: {},
      photos: [photo("asset-0")],
      client,
    })).rejects.toThrow(/650 KB/);
  });

  it("still opens a case when every photo fails to read", async () => {
    const result = await uploadDebugCase({
      localDate: "2026-11-29",
      scope: "global",
      payload: { kind: "fitlogr.debug" },
      photos: [photo("asset-0")],
      client: {
        readPhoto: async () => {
          throw new Error("This photo is not on this phone.");
        },
        createCase: async () => ({ case_id: "abc1234567", reference: "ada@example.com:2026-11-29:abc1234567", expires_at: "2026-12-14T20:00:00.000Z" }),
        uploadPhoto: async () => {
          throw new Error("should not upload");
        },
      },
    });
    expect(result.uploaded).toBe(0);
    expect(result.failures).toHaveLength(1);
    expect(result.reference).toBe(debugCaseReference("ada@example.com", "2026-11-29", "abc1234567"));
  });
});

function photo(assetId: string): DebugPhotoRef {
  return {
    assetId,
    photoId: null,
    filename: null,
    localDate: "2026-11-29",
    status: "pending",
    source: "stored",
    metadata: { status: "pending" },
  };
}
