import { describe, expect, it } from "vitest";
import { BALANCE_YELLOW_MAX_KCAL, balanceTone } from "./reviewCharts";
import { defaultCaloriePlan, snapshotForDate, withTargetBurn } from "./caloriePlan";
import {
  buildLockScreenSummary,
  formatGroupedNumber,
  lockScreenAdherence,
  lockScreenCompactTrailing,
  lockScreenDetail,
  lockScreenHeadlineText,
  lockScreenPercentUsed,
  macroBarRatio,
  type LockScreenSummaryInput,
} from "./lockScreenSummary";

const TODAY = "2026-11-29";

function input(overrides: Partial<LockScreenSummaryInput> = {}): LockScreenSummaryInput {
  const settings = defaultCaloriePlan(2500, TODAY);
  return {
    dateISO: TODAY,
    snapshot: snapshotForDate(settings, TODAY),
    eatenKcal: 1734,
    burnedKcal: 488,
    proteinG: 78,
    carbsG: 229,
    fatG: 58,
    baseMacros: { proteinG: 140, carbsG: 250, fatG: 80 },
    scaleMacrosWithPlan: true,
    ...overrides,
  };
}

describe("lock screen summary payload", () => {
  it("matches the lock screen mockup on a maintain day", () => {
    const state = buildLockScreenSummary(input());
    expect(state).toMatchObject({
      dateISO: TODAY,
      caloriesRemaining: 1254,
      percentUsed: 58,
      status: "on_target",
      eatenKcal: 1734,
      burnedKcal: 488,
      proteinG: 78,
      proteinGoalG: 140,
      carbsG: 229,
      carbsGoalG: 250,
      fatG: 58,
      fatGoalG: 80,
    });
    expect(lockScreenHeadlineText(state)).toBe("1,254 kcal left");
    expect(lockScreenDetail(state)).toBe("1,734 eaten · +488 burned");
    expect(lockScreenCompactTrailing(state)).toBe("1,254 left");
    expect(macroBarRatio(state.proteinG, state.proteinGoalG)).toBeCloseTo(78 / 140);
    expect(macroBarRatio(state.carbsG, state.carbsGoalG)).toBeCloseTo(229 / 250);
    expect(macroBarRatio(state.fatG, state.fatGoalG)).toBeCloseTo(58 / 80);
  });

  it("keeps the local calendar date it was given", () => {
    expect(buildLockScreenSummary(input()).dateISO).toBe("2026-11-29");
    expect(() => buildLockScreenSummary(input({ dateISO: "2026-11-29T00:00:00.000Z" }))).toThrow(/Invalid date/);
    expect(() => buildLockScreenSummary(input({ dateISO: "2026-11-31" }))).toThrow(/Invalid date/);
  });

  it("uses the same over bands as the Review charts", () => {
    expect(lockScreenAdherence(0)).toBe("on_target");
    expect(lockScreenAdherence(1)).toBe("on_target");
    expect(lockScreenAdherence(-1)).toBe("off");
    expect(lockScreenAdherence(-BALANCE_YELLOW_MAX_KCAL)).toBe("off");
    expect(lockScreenAdherence(-(BALANCE_YELLOW_MAX_KCAL + 1))).toBe("way_off");
    expect(lockScreenAdherence(40)).toBe(balanceTone(-40) === "green" ? "on_target" : "off");
    const slightly = buildLockScreenSummary(input({ eatenKcal: 2500 + 488 + 250 }));
    expect(slightly.caloriesRemaining).toBe(-250);
    expect(slightly.status).toBe("off");
    expect(lockScreenHeadlineText(slightly)).toBe("250 kcal over");
    expect(lockScreenCompactTrailing(slightly)).toBe("250 over");
    const way = buildLockScreenSummary(input({ eatenKcal: 2500 + 488 + 251 }));
    expect(way.caloriesRemaining).toBe(-251);
    expect(way.status).toBe("way_off");
    expect(lockScreenHeadlineText(way)).toBe("251 kcal over");
  });

  it("lets the percent pass 100 and still fills a full bar once macros pass their allowance", () => {
    const state = buildLockScreenSummary(input({ eatenKcal: 4000, proteinG: 200, carbsG: 0, fatG: -4 }));
    expect(state.percentUsed).toBe(Math.round((4000 / (2500 + 488)) * 100));
    expect(state.percentUsed).toBeGreaterThan(100);
    expect(macroBarRatio(state.proteinG, state.proteinGoalG)).toBe(1);
    expect(macroBarRatio(0, 140)).toBe(0);
    expect(macroBarRatio(10, 0)).toBe(0);
    expect(macroBarRatio(Number.NaN, 140)).toBe(0);
    expect(state.fatG).toBe(0);
  });

  it("matches the Log allowance when the day is below baseline and when a burn is planned", () => {
    const deficit = defaultCaloriePlan(1900, TODAY);
    deficit.dailyPlan = { startDate: TODAY, endDate: null, day: { type: "deficit", amount: 500 } };
    const below = buildLockScreenSummary(
      input({
        snapshot: snapshotForDate(deficit, TODAY),
        eatenKcal: 1500,
        burnedKcal: 391,
        scaleMacrosWithPlan: false,
        baseMacros: { proteinG: 140, carbsG: 200, fatG: 60 },
      }),
    );
    expect(below.caloriesRemaining).toBe(291);
    expect(below.percentUsed).toBe(Math.round((1500 / (1400 + 391)) * 100));
    expect(below.carbsGoalG).toBe(200);
    expect(below.fatGoalG).toBe(60);

    const planned = defaultCaloriePlan(2000, TODAY);
    planned.dailyPlan = { startDate: TODAY, endDate: null, day: withTargetBurn({ type: "maintain" }, 500) };
    const withBurn = buildLockScreenSummary(
      input({
        snapshot: snapshotForDate(planned, TODAY),
        eatenKcal: 2000,
        burnedKcal: 500,
      }),
    );
    expect(withBurn.caloriesRemaining).toBe(500);
    expect(withBurn.percentUsed).toBe(80);
    expect(lockScreenPercentUsed(withBurn && snapshotForDate(planned, TODAY), 2000, 500)).toBe(80);
  });

  it("scales carb and fat allowances with the day and clears them on a fast day", () => {
    const settings = defaultCaloriePlan(2500, TODAY);
    settings.dailyPlan = { startDate: TODAY, endDate: null, day: { type: "deficit", amount: 500 } };
    const scaled = buildLockScreenSummary(
      input({
        snapshot: snapshotForDate(settings, TODAY),
        baseMacros: { proteinG: 140, carbsG: 200, fatG: 60 },
      }),
    );
    expect(scaled.proteinGoalG).toBe(140);
    expect(scaled.carbsGoalG).toBeLessThan(200);
    expect(scaled.fatGoalG).toBeLessThan(60);

    const fast = defaultCaloriePlan(2500, TODAY);
    fast.fastAllowanceKcal = 200;
    fast.dailyPlan = { startDate: TODAY, endDate: null, day: { type: "fast" } };
    const fasting = buildLockScreenSummary(
      input({
        snapshot: snapshotForDate(fast, TODAY),
        eatenKcal: 50,
        burnedKcal: 400,
      }),
    );
    expect(fasting.caloriesRemaining).toBe(150);
    expect(fasting.burnedKcal).toBe(400);
    expect(fasting.percentUsed).toBe(25);
    expect(fasting.status).toBe("on_target");
    expect(fasting.proteinGoalG).toBe(0);
    expect(fasting.carbsGoalG).toBe(0);
    expect(fasting.fatGoalG).toBe(0);
    expect(macroBarRatio(fasting.proteinG, fasting.proteinGoalG)).toBe(0);

    const closed = defaultCaloriePlan(2500, TODAY);
    closed.fastAllowanceKcal = 0;
    closed.dailyPlan = { startDate: TODAY, endDate: null, day: { type: "fast" } };
    const overFast = buildLockScreenSummary(input({ snapshot: snapshotForDate(closed, TODAY), eatenKcal: 300, burnedKcal: 0 }));
    expect(overFast.caloriesRemaining).toBe(-300);
    expect(overFast.status).toBe("way_off");
    expect(overFast.percentUsed).toBe(100);
    expect(lockScreenDetail(overFast)).toBe("300 eaten · +0 burned");
  });

  it("groups thousands and treats a non-finite burn as zero", () => {
    expect(formatGroupedNumber(0)).toBe("0");
    expect(formatGroupedNumber(999)).toBe("999");
    expect(formatGroupedNumber(1000)).toBe("1,000");
    expect(formatGroupedNumber(1254.4)).toBe("1,254");
    expect(formatGroupedNumber(-1254)).toBe("-1,254");
    const state = buildLockScreenSummary(input({ eatenKcal: 10.6, burnedKcal: Number.NaN }));
    expect(state.eatenKcal).toBe(11);
    expect(state.burnedKcal).toBe(0);
    expect(lockScreenHeadlineText(buildLockScreenSummary(input({ eatenKcal: 2988 })))).toBe("0 kcal left");
  });
});
