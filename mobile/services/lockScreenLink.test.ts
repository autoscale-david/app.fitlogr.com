import { describe, expect, it } from "vitest";
import { LOCK_SCREEN_URL, firstQueryValue, isLockScreenPath, redirectLockScreenPath, selectedLogDate, shouldApplyFocusDate } from "./lockScreenLink";

const NOW = new Date(2026, 10, 29, 18, 35, 0);

describe("lock screen deep link", () => {
  it("opens today's Log tab from the Live Activity URL", () => {
    expect(LOCK_SCREEN_URL).toBe("fitlogr://today");
    expect(isLockScreenPath("fitlogr://today")).toBe(true);
    expect(isLockScreenPath("fitlogr://today/")).toBe(true);
    expect(isLockScreenPath("fitlogr://today?x=1")).toBe(true);
    expect(isLockScreenPath("fitlogr:///today")).toBe(true);
    expect(isLockScreenPath("/today")).toBe(true);
    expect(isLockScreenPath("today")).toBe(true);
    expect(isLockScreenPath("fitlogr://settings")).toBe(false);
    expect(isLockScreenPath("fitlogr://today/meals")).toBe(false);
    expect(isLockScreenPath("https://fitlogr.com/today")).toBe(false);
    expect(isLockScreenPath("")).toBe(false);

    expect(redirectLockScreenPath("fitlogr://today", NOW)).toBe(`/?date=2026-11-29&lock=${NOW.getTime()}`);
    expect(redirectLockScreenPath("/settings", NOW)).toBe("/settings");
    expect(redirectLockScreenPath("fitlogr://today", new Date(2026, 10, 30, 0, 5))).toBe(
      `/?date=2026-11-30&lock=${new Date(2026, 10, 30, 0, 5).getTime()}`,
    );
  });

  it("uses the named day and keeps an older focus date from pulling the log away", () => {
    expect(firstQueryValue(["2026-11-29", "2026-11-01"])).toBe("2026-11-29");
    expect(firstQueryValue(undefined)).toBeUndefined();
    expect(selectedLogDate("2026-11-01", "2026-11-29")).toBe("2026-11-29");
    expect(selectedLogDate("2026-11-01", "not-a-date")).toBe("2026-11-01");
    expect(selectedLogDate("2026-11-01", undefined)).toBe("2026-11-01");

    expect(shouldApplyFocusDate("123", "2026-11-01", "2026-11-01")).toBe(false);
    expect(shouldApplyFocusDate("123", "2026-11-02", "2026-11-01")).toBe(true);
    expect(shouldApplyFocusDate(undefined, "2026-11-01", null)).toBe(true);
    expect(shouldApplyFocusDate(undefined, "yesterday", null)).toBe(false);
    expect(shouldApplyFocusDate(undefined, null, null)).toBe(false);
  });
});
