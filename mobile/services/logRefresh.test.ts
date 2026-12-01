import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { LOG_PHOTO_PRIME_BUDGET_MS, finishWithin, logDayQuery, logPullCanStart, logPullScrollProps, reloadLogSelection } from "./logRefresh";
import {
  PULL_REFRESH_TIMEOUT_MS,
  QUICK_SCAN_COOLDOWN_MS,
  createRefreshCoordinator,
  performPullRefresh,
  type RefreshDeps,
  type RefreshReason,
} from "./refresh";

const here = dirname(fileURLToPath(import.meta.url));
const SELECTED = "2026-12-01";

interface ShownDay {
  meals: number;
  workouts: number;
  eatenKcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  activeBurnedKcal: number;
}

function emptyDay(): ShownDay {
  return { meals: 0, workouts: 0, eatenKcal: 0, proteinG: 0, carbsG: 0, fatG: 0, activeBurnedKcal: 0 };
}

describe("Log pull scroll", () => {
  it("bounces when the day has nothing logged or only a few rows", () => {
    const props = logPullScrollProps();
    expect(props).toEqual({ alwaysBounceVertical: true, bounces: true, overScrollMode: "always" });
    const viewport = 844;
    expect(logPullCanStart(0, viewport)).toBe(true);
    expect(logPullCanStart(180, viewport)).toBe(true);
    expect(logPullCanStart(2400, viewport)).toBe(true);
    expect(logPullCanStart(2400, viewport, { ...props, alwaysBounceVertical: false })).toBe(true);
    expect(logPullCanStart(180, viewport, { ...props, alwaysBounceVertical: false })).toBe(false);
    expect(logPullCanStart(180, viewport, { ...props, bounces: false })).toBe(false);
    expect(logPullCanStart(180, 0)).toBe(false);
  });

  it("bounds the Log scroll view and reloads the selected day after the shared rescan", () => {
    const screen = readFileSync(join(here, "../app/(tabs)/index.tsx"), "utf8");
    const hook = readFileSync(join(here, "../hooks/useScreenRefresh.ts"), "utf8");
    expect(screen).toContain("<View style={styles.screen} collapsable={false}>");
    expect(screen).toContain("style={styles.fill}");
    expect(screen).toContain("alwaysBounceVertical={pullScroll.alwaysBounceVertical}");
    expect(screen).toContain("bounces={pullScroll.bounces}");
    expect(screen).toContain("overScrollMode={pullScroll.overScrollMode}");
    expect(screen).toContain("refreshControl={refreshControl}");
    expect(screen).toContain("useScreenRefresh(() => loadVisible(selected))");
    expect(screen).toContain("reloadLogSelection");
    expect(screen).toContain("finishWithin(primeMealPhotos(loaded.day.meals).catch(() => undefined), LOG_PHOTO_PRIME_BUDGET_MS)");
    // Content grown to the viewport is equal to it, not smaller, so iOS will not start the drag.
    expect(screen).not.toContain("flexGrow");
    expect(hook).toContain("performPullRefresh");
    expect(hook).toContain("pull: () => onPullRefresh()");
  });
});

describe("Log photo prime budget", () => {
  it("stays under a second so a slow photo does not hold the spinner", () => {
    expect(LOG_PHOTO_PRIME_BUDGET_MS).toBeGreaterThanOrEqual(200);
    expect(LOG_PHOTO_PRIME_BUDGET_MS).toBeLessThanOrEqual(800);
  });

  it("paints when priming never finishes, and skips the wait when it does", async () => {
    let fire = (): void => {};
    let settled = false;
    const hung = finishWithin(new Promise(() => {}), LOG_PHOTO_PRIME_BUDGET_MS, (callback, ms) => {
      expect(ms).toBe(LOG_PHOTO_PRIME_BUDGET_MS);
      fire = callback;
      return () => {};
    }).then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    fire();
    await hung;
    expect(settled).toBe(true);

    let cancelled = false;
    await finishWithin(Promise.resolve(), LOG_PHOTO_PRIME_BUDGET_MS, () => {
      return () => {
        cancelled = true;
      };
    });
    expect(cancelled).toBe(true);
  });
});

describe("Log day query", () => {
  it("uses the local calendar day and its Sunday week", () => {
    const query = logDayQuery(SELECTED);
    const noon = new Date(2026, 11, 1);
    const sunday = new Date(noon);
    sunday.setDate(noon.getDate() - noon.getDay());
    const iso = (date: Date) =>
      `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    expect(query.date).toBe(SELECTED);
    expect(query.weekStart).toBe(iso(sunday));
    expect(query.weekStart).toBe("2026-11-29");
    expect(query.weekEnd).toBe("2026-12-05");
    expect(query.date).not.toBe(new Date(Date.UTC(2026, 11, 1)).toISOString());
  });

  it("refuses a UTC timestamp instead of slicing a day off it", async () => {
    const loadDay = vi.fn();
    const loadWeek = vi.fn();
    await expect(reloadLogSelection("2026-12-01T08:00:00.000Z", { loadDay, loadWeek })).rejects.toThrow(/local calendar date/);
    await expect(reloadLogSelection("2026-02-31", { loadDay, loadWeek })).rejects.toThrow(/local calendar date/);
    expect(loadDay).not.toHaveBeenCalled();
    expect(loadWeek).not.toHaveBeenCalled();
  });
});

describe("Log pull-to-refresh", () => {
  it("rescans photos and Apple Health, then reloads that local day's meals and totals", async () => {
    const days = new Map<string, ShownDay>();
    days.set(SELECTED, { ...emptyDay(), meals: 1, eatenKcal: 100, proteinG: 10, carbsG: 10, fatG: 5 });
    const order: string[] = [];
    let releaseScan: (value: { meals: number }) => void = () => {};
    const scanGate = new Promise<{ meals: number }>((resolve) => {
      releaseScan = resolve;
    });
    const scan = vi.fn(async (reason: RefreshReason) => {
      order.push(`scan:${reason}`);
      if (reason !== "pull") return { meals: 0 };
      await scanGate;
      const row = days.get(SELECTED) ?? emptyDay();
      row.meals += 1;
      row.eatenKcal += 480;
      row.proteinG += 32;
      row.carbsG += 41;
      row.fatG += 18;
      days.set(SELECTED, row);
      return { meals: 1 };
    });
    const refreshStatus = vi.fn(async (reason: RefreshReason) => {
      order.push(`status:${reason}`);
      const row = days.get(SELECTED) ?? emptyDay();
      row.workouts += 1;
      row.activeBurnedKcal += 220;
      days.set(SELECTED, row);
    });
    const deps = harness({ scan, refreshStatus });
    const coord = createRefreshCoordinator(deps);
    await coord.focus();
    deps.advance(QUICK_SCAN_COOLDOWN_MS - 1);
    await expect(coord.focus()).resolves.toMatchObject({ status: "cooldown" });

    let shown: ShownDay | null = null;
    const refreshing = performPullRefresh({
      notifyChange: () => order.push("notify"),
      pull: () => coord.pull(),
      reload: async () => {
        order.push("reload");
        const loaded = await reloadLogSelection(SELECTED, {
          loadDay: async (date) => {
            expect(date).toBe(SELECTED);
            return days.get(date) ?? emptyDay();
          },
          loadWeek: async (from, to) => {
            expect(from).toBe("2026-11-29");
            expect(to).toBe("2026-12-05");
            return { from, to };
          },
        });
        shown = loaded.day;
      },
    });

    await vi.waitFor(() => expect(order).toContain("scan:pull"));
    expect(order).not.toContain("reload");
    expect(shown).toBeNull();
    releaseScan({ meals: 1 });
    await refreshing;

    expect(order.at(-1)).toBe("reload");
    expect(order.indexOf("notify")).toBeLessThan(order.indexOf("scan:pull"));
    expect(order.indexOf("status:pull")).toBeLessThan(order.indexOf("reload"));
    expect(order.indexOf("scan:pull")).toBeLessThan(order.indexOf("reload"));
    expect(order.filter((item) => item === "scan:focus")).toEqual(["scan:focus"]);
    expect(shown).toEqual({
      meals: 2,
      workouts: 1,
      eatenKcal: 580,
      proteinG: 42,
      carbsG: 51,
      fatG: 23,
      activeBurnedKcal: 220,
    });
    expect(days.has("2026-11-30")).toBe(false);
    expect(scan).toHaveBeenCalledWith("pull");
    expect(refreshStatus).toHaveBeenCalledExactlyOnceWith("pull");
  });

  it("still rescans an empty day and reloads zeros when nothing new was logged", async () => {
    const deps = harness();
    const coord = createRefreshCoordinator(deps);
    let shown: ShownDay | null = null;
    await performPullRefresh({
      notifyChange: () => {},
      pull: () => coord.pull(),
      reload: async () => {
        const loaded = await reloadLogSelection(SELECTED, {
          loadDay: async (date) => {
            expect(date).toBe(SELECTED);
            return emptyDay();
          },
          loadWeek: async (from, to) => {
            expect(from).toBe("2026-11-29");
            expect(to).toBe("2026-12-05");
            return { from, to };
          },
        });
        shown = loaded.day;
      },
    });
    expect(deps.scan).toHaveBeenCalledExactlyOnceWith("pull");
    expect(deps.refreshStatus).toHaveBeenCalledExactlyOnceWith("pull");
    expect(shown).toEqual(emptyDay());
  });

  it("reloads after a failed pull and after the spinner timeout, then picks up the finished scan", async () => {
    const events: string[] = [];
    await performPullRefresh({
      notifyChange: () => events.push("notify"),
      pull: async () => {
        events.push("pull");
        throw new Error("offline");
      },
      reload: async () => {
        events.push("reload");
      },
    });
    expect(events).toEqual(["notify", "pull", "reload"]);

    const days = new Map<string, ShownDay>();
    let fire = (): void => {};
    let releaseScan: (value: { meals: number }) => void = () => {};
    const scanGate = new Promise<{ meals: number }>((resolve) => {
      releaseScan = resolve;
    });
    const deps = harness({
      schedule: (callback, ms) => {
        expect(ms).toBe(PULL_REFRESH_TIMEOUT_MS);
        fire = callback;
        return () => {};
      },
      scan: vi.fn(async () => {
        const result = await scanGate;
        days.set(SELECTED, { ...emptyDay(), meals: result.meals, eatenKcal: 900, proteinG: 60, carbsG: 80, fatG: 30 });
        return result;
      }),
    });
    const coord = createRefreshCoordinator(deps);
    const pulls: ShownDay[] = [];
    const done = performPullRefresh({
      notifyChange: () => {},
      pull: () => coord.pull(),
      reload: async () => {
        const loaded = await reloadLogSelection(SELECTED, {
          loadDay: async () => days.get(SELECTED) ?? emptyDay(),
          loadWeek: async () => ({}),
        });
        pulls.push(loaded.day);
      },
    });
    await vi.waitFor(() => expect(deps.scan).toHaveBeenCalledOnce());
    expect(pulls).toEqual([]);
    fire();
    await done;
    expect(pulls).toEqual([emptyDay()]);

    releaseScan({ meals: 2 });
    await vi.waitFor(() => expect(deps.notifyChange).toHaveBeenCalled());
    const after = await reloadLogSelection(SELECTED, {
      loadDay: async (date) => {
        expect(date).toBe(SELECTED);
        return days.get(date) ?? emptyDay();
      },
      loadWeek: async () => ({}),
    });
    expect(after.query.date).toBe(SELECTED);
    expect(after.day).toMatchObject({ meals: 2, eatenKcal: 900, proteinG: 60, carbsG: 80, fatG: 30 });
  });
});

function harness(overrides: Partial<RefreshDeps> = {}): RefreshDeps & { advance: (ms: number) => void } {
  let now = 1_700_000_000_000;
  const scan = vi.fn(async (_reason: RefreshReason) => ({ meals: 0 }));
  const refreshStatus = vi.fn(async (_reason: RefreshReason) => {});
  const notifyChange = vi.fn();
  return {
    now: () => now,
    isExpoGo: () => false,
    photoAccess: async () => "full",
    scan,
    refreshStatus,
    notifyChange,
    advance: (ms: number) => {
      now += ms;
    },
    ...overrides,
  };
}
