import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { localDateISO } from "./dates";
import { SETTINGS_DEBUG_LOG_HREF, dailyDebugLogPath, dailyDebugLogRoute, isLocalCalendarDate } from "./debugLogRoute";

const here = dirname(fileURLToPath(import.meta.url));

describe("View Debug Log from the Log view", () => {
  it("opens today's daily debug log for the selected local date", () => {
    const selected = localDateISO(new Date(2026, 11, 2, 20, 55, 0));
    expect(selected).toBe("2026-12-02");
    expect(isLocalCalendarDate(selected)).toBe(true);
    expect(dailyDebugLogRoute(selected)).toEqual({
      pathname: "/settings/photos/[date]",
      params: { date: "2026-12-02" },
    });
    expect(dailyDebugLogPath(selected)).toBe("/settings/photos/2026-12-02");
  });

  it("opens a past day's daily debug log for the selected local date", () => {
    const selected = localDateISO(new Date(2026, 10, 29, 23, 45, 0));
    expect(selected).toBe("2026-11-29");
    expect(dailyDebugLogRoute(selected)).toEqual({
      pathname: "/settings/photos/[date]",
      params: { date: "2026-11-29" },
    });
    expect(dailyDebugLogPath(selected)).toBe("/settings/photos/2026-11-29");
  });

  it("uses local calendar fields and does not slice a UTC timestamp", () => {
    const evening = new Date(2026, 11, 2, 23, 30, 0);
    const selected = localDateISO(evening);
    expect(selected).toBe("2026-12-02");
    expect(dailyDebugLogPath(selected)).toBe("/settings/photos/2026-12-02");
    const utcDay = evening.toISOString().slice(0, 10);
    if (utcDay !== selected) expect(dailyDebugLogPath(selected)).not.toBe(`/settings/photos/${utcDay}`);

    expect(isLocalCalendarDate("2026-12-03T04:55:00.000Z")).toBe(false);
    expect(isLocalCalendarDate("2026-02-31")).toBe(false);
    const fallback = dailyDebugLogRoute("2026-12-03T04:55:00.000Z");
    expect(fallback.params.date).toBe(localDateISO());
    expect(fallback.pathname).toBe("/settings/photos/[date]");
    expect(dailyDebugLogPath("2026-02-31")).toBe(`/settings/photos/${localDateISO()}`);
  });

  it("pushes the selected day from Log and leaves Settings on the debug list", () => {
    const picker = readFileSync(join(here, "../components/MealPhotoPicker.tsx"), "utf8");
    const log = readFileSync(join(here, "../app/(tabs)/index.tsx"), "utf8");
    const data = readFileSync(join(here, "../app/settings/data.tsx"), "utf8");
    const legacy = readFileSync(join(here, "../app/settings/photos.tsx"), "utf8");
    const day = readFileSync(join(here, "../app/settings/photos/[date].tsx"), "utf8");
    const chrome = readFileSync(join(here, "../components/settingsUi.tsx"), "utf8");

    expect(picker).toContain("router.push(dailyDebugLogRoute(selectedDate))");
    expect(picker).not.toContain('router.push("/settings/debug")');
    expect(picker).not.toContain("router.replace");
    expect(log).toContain("selectedDate={selected}");
    expect(SETTINGS_DEBUG_LOG_HREF).toBe("/settings/debug");
    expect(data).toContain('router.push("/settings/debug")');
    expect(legacy).toContain('href="/settings/debug"');
    expect(day).toContain("<DetailScreen");
    expect(chrome).toContain('router.canGoBack() ? router.back() : router.replace("/settings")');
  });
});
