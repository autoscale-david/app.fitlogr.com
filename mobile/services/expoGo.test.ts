import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import Constants from "expo-constants";
import { detectExpoGo, isExpoGo } from "./expoGo";
import { formatLocalDateTime } from "./dates";
import { summarizeHistoryWindow } from "./engine/auditQuery";

const mobileRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("Expo Go runtime detection", () => {
  it("returns false on a native preview/standalone build even when expoGoConfig is non-null", () => {
    const mutable = Constants as Record<string, unknown>;
    const previous = mutable.expoGoConfig;
    try {
      // Simulates expo-constants returning the embedded manifest object from Constants.expoGoConfig
      // on a fresh native preview build before an OTA update with a `metadata` key is applied.
      mutable.expoGoConfig = { id: "embedded-manifest", commitTime: Date.now(), assets: [] };
      expect(isExpoGo()).toBe(false);
    } finally {
      mutable.expoGoConfig = previous;
    }
  });

  it("returns true only when native ExpoGo module is present or appOwnership is expo", () => {
    expect(detectExpoGo({ runningInExpoGo: false, appOwnership: null })).toBe(false);
    expect(detectExpoGo({ runningInExpoGo: false, appOwnership: "standalone" })).toBe(false);
    expect(detectExpoGo({ runningInExpoGo: true, appOwnership: null })).toBe(true);
    expect(detectExpoGo({ runningInExpoGo: false, appOwnership: "expo" })).toBe(true);
  });
});

describe("PhotoClassifier native Expo module autolinking layout", () => {
  it("keeps PhotoClassifier.podspec under ios/ so expo-modules-autolinking registers PhotoClassifierModule", () => {
    const iosPodspec = join(mobileRoot, "modules/photo-classifier/ios/PhotoClassifier.podspec");
    const rootPodspec = join(mobileRoot, "modules/photo-classifier/PhotoClassifier.podspec");
    expect(existsSync(iosPodspec)).toBe(true);
    expect(existsSync(rootPodspec)).toBe(false);

    const spec = readFileSync(iosPodspec, "utf8");
    expect(spec).toContain("File.join(__dir__, '..', 'package.json')");
    expect(spec).toContain("s.source_files = '**/*.{h,m,mm,swift}'");
    expect(spec).toContain("s.dependency 'ExpoModulesCore'");
  });
});

describe("summarizeHistoryWindow", () => {
  it("queries local calendar dates and aggregates photos, meals, and health records", async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    const results = [{ n: 42 }, { n: 12 }, { n: 30 }, { n: 8 }, { n: 5 }];
    let idx = 0;
    const db = {
      async getFirstAsync(sql: string, ...params: unknown[]) {
        calls.push({ sql, params });
        return results[idx++];
      },
    };
    const now = new Date(2026, 10, 29, 15, 6, 0);
    const counts = await summarizeHistoryWindow(db as never, 90, now);
    expect(counts).toEqual({ photos: 42, meals: 12, healthRecords: 43 });
    // 90 local calendar days ending 2026-11-29 starts on 2026-09-01
    for (const call of calls) {
      expect(call.params).toEqual(["2026-09-01"]);
    }
  });
});

describe("formatLocalDateTime", () => {
  it("formats local timestamps as Month Day @ h:mmam/pm without raw ISO strings", () => {
    const afternoon = new Date(2026, 10, 29, 16, 1, 0).toISOString();
    expect(formatLocalDateTime(afternoon)).toBe("Nov 29 @ 4:01pm");
    const midnight = new Date(2026, 0, 5, 0, 5, 0).toISOString();
    expect(formatLocalDateTime(midnight)).toBe("Jan 5 @ 12:05am");
    expect(formatLocalDateTime(null)).toBeNull();
    expect(formatLocalDateTime("not-a-date")).toBeNull();
  });
});
