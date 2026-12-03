import { describe, expect, it } from "vitest";
import { applyDayPlan, defaultCaloriePlan, snapshotForDate, type CaloriePlanSettings, type DayPlan, type DayPlanSnapshot } from "./caloriePlan";
import {
  BALANCE_YELLOW_MAX_KCAL,
  addCalendarMonths,
  balanceSummary,
  buildReviewBuckets,
  buildReviewDay,
  canStepReviewForward,
  countsForFoodMacroAverage,
  eachCalendarDate,
  energySummary,
  foodMacroAverages,
  foodSummary,
  formatBalanceStat,
  formatEnergyStat,
  formatFoodMacroGrams,
  formatFoodMacroLine,
  formatFoodStat,
  formatReviewRange,
  formatWeightHeader,
  kgToLb,
  macroCalorieSegments,
  reviewRangeIncludesToday,
  reviewWindow,
  stepReviewWindow,
  weightSegments,
  type ReviewDay,
  type ReviewDaySource,
} from "./reviewCharts";

const TODAY = "2026-11-29";

function plan(day: DayPlan, maintenance = 2000, start = "2020-01-01"): CaloriePlanSettings {
  const settings = defaultCaloriePlan(maintenance, start);
  return applyDayPlan(settings, { planType: "daily" }, day);
}

function day(partial: Partial<ReviewDaySource> & { date: string }, settings = plan({ type: "maintain" })): ReviewDay {
  return buildReviewDay({
    today: TODAY,
    eatenKcal: 0,
    proteinG: 0,
    carbsG: 0,
    fatG: 0,
    activeBurnKcal: 0,
    weightKg: null,
    settings,
    storedSnapshot: null,
    ...partial,
  });
}

function dates(start: string, end: string): string[] {
  return eachCalendarDate(start, end);
}

describe("review range stepping", () => {
  it("builds the mockup week and a current 7-day window ending today", () => {
    const mockup = reviewWindow("7d", "2026-11-07");
    expect(mockup).toEqual({ span: "7d", start: "2026-11-01", end: "2026-11-07" });
    expect(formatReviewRange(mockup)).toBe("Nov 1, 2026 - Nov 7, 2026");

    const current = reviewWindow("7d", TODAY);
    expect(current).toEqual({ span: "7d", start: "2026-11-23", end: TODAY });
    expect(reviewRangeIncludesToday(current, TODAY)).toBe(true);
    expect(canStepReviewForward(current, TODAY)).toBe(false);
    expect(stepReviewWindow(current, 1, TODAY)).toEqual(current);
  });

  it("steps 7 days without overlap and clamps the forward step on today", () => {
    const current = reviewWindow("7d", TODAY);
    const previous = stepReviewWindow(current, -1, TODAY);
    expect(previous).toEqual({ span: "7d", start: "2026-11-16", end: "2026-11-22" });
    expect(reviewRangeIncludesToday(previous, TODAY)).toBe(false);
    expect(canStepReviewForward(previous, TODAY)).toBe(true);
    expect(stepReviewWindow(previous, 1, TODAY)).toEqual(current);

    const near = reviewWindow("7d", "2026-11-26");
    expect(stepReviewWindow(near, 1, TODAY)).toEqual(current);
    expect(canStepReviewForward(stepReviewWindow(near, 1, TODAY), TODAY)).toBe(false);
  });

  it("keeps 30-day windows contiguous and 30 days long", () => {
    const current = reviewWindow("30d", TODAY);
    expect(current.start).toBe("2026-10-31");
    expect(dates(current.start, current.end)).toHaveLength(30);
    const previous = stepReviewWindow(current, -1, TODAY);
    expect(previous.end).toBe("2026-10-30");
    expect(dates(previous.start, previous.end)).toHaveLength(30);
    expect(stepReviewWindow(previous, 1, TODAY)).toEqual(current);
  });

  it("steps 3-month and 12-month windows by calendar months, including a leap day", () => {
    expect(addCalendarMonths("2024-05-31", -3)).toBe("2024-02-29");
    expect(reviewWindow("3m", "2024-05-31").start).toBe("2024-03-01");
    expect(addCalendarMonths("2025-03-31", -1)).toBe("2025-02-28");
    expect(addCalendarMonths("2026-01-15", -1)).toBe("2025-12-15");

    const quarter = reviewWindow("3m", TODAY);
    expect(quarter.start).toBe("2026-08-30");
    const olderQuarter = stepReviewWindow(quarter, -1, TODAY);
    expect(olderQuarter.end).toBe("2026-08-29");
    expect(stepReviewWindow(olderQuarter, 1, TODAY)).toEqual(quarter);

    const year = reviewWindow("12m", TODAY);
    expect(year.start).toBe("2025-11-30");
    const olderYear = stepReviewWindow(year, -1, TODAY);
    expect(olderYear.end).toBe("2025-11-29");
    expect(dates(olderYear.start, olderYear.end).at(-1)).toBe(olderYear.end);
    expect(stepReviewWindow(olderYear, 1, TODAY)).toEqual(year);
  });

  it("walks an old window forward until the range includes today and then disables >", () => {
    let window = reviewWindow("7d", "2026-01-15");
    for (let guard = 0; guard < 80 && canStepReviewForward(window, TODAY); guard += 1) {
      const next = stepReviewWindow(window, 1, TODAY);
      expect(next.end <= TODAY).toBe(true);
      expect(next.end > window.end).toBe(true);
      window = next;
    }
    expect(window.end).toBe(TODAY);
    expect(reviewRangeIncludesToday(window, TODAY)).toBe(true);
    expect(canStepReviewForward(window, TODAY)).toBe(false);
  });

  it("does not slice a daylight-saving weekend into the wrong local days", () => {
    expect(eachCalendarDate("2026-03-07", "2026-03-09")).toEqual(["2026-03-07", "2026-03-08", "2026-03-09"]);
    expect(eachCalendarDate("2026-11-07", "2026-11-01")).toEqual([]);
  });
});

describe("review bucketing", () => {
  function series(start: string, end: string, settings = plan({ type: "maintain" })): ReviewDay[] {
    return dates(start, end).map((date) => day({ date }, settings));
  }

  it("labels a Sunday-start week with that week's letters and a Monday-start week differently", () => {
    const sunday = buildReviewBuckets(series("2026-11-01", "2026-11-07"), "7d");
    expect(sunday.map((bucket) => bucket.label)).toEqual(["S", "M", "T", "W", "T", "F", "S"]);
    expect(sunday.every((bucket) => bucket.showLabel)).toBe(true);

    const monday = buildReviewBuckets(series("2026-11-02", "2026-11-08"), "7d");
    expect(monday.map((bucket) => bucket.label)).toEqual(["M", "T", "W", "T", "F", "S", "S"]);
  });

  it("keeps 30 daily buckets and shows a sparse set of date ticks", () => {
    const buckets = buildReviewBuckets(series("2026-10-31", TODAY), "30d");
    expect(buckets).toHaveLength(30);
    expect(buckets.flatMap((bucket, index) => (bucket.showLabel ? [index] : []))).toEqual([0, 7, 14, 21, 28]);
    expect(buckets[0]?.label).toBe("Oct 31");
    expect(buckets[7]?.label).toBe("Nov 7");
    expect(buckets[14]?.label).toBe("14");
  });

  it("groups 3 months into Sunday-start weeks, keeping a short opening week", () => {
    const window = reviewWindow("3m", "2026-10-31");
    expect(window.start).toBe("2026-08-01");
    const buckets = buildReviewBuckets(series(window.start, window.end), "3m");
    expect(buckets[0]).toMatchObject({ start: "2026-08-01", end: "2026-08-01", label: "Aug 1", showLabel: true });
    expect(buckets[1]).toMatchObject({ start: "2026-08-02", end: "2026-08-08" });
    expect(dates(buckets[1]!.start, buckets[1]!.end)).toHaveLength(7);
    expect(buckets.map((bucket) => bucket.showLabel).filter(Boolean).length).toBeGreaterThanOrEqual(3);
    const covered = buckets.flatMap((bucket) => dates(bucket.start, bucket.end));
    expect(covered).toEqual(dates(window.start, window.end));
  });

  it("groups 12 months into calendar months with initial labels", () => {
    const window = reviewWindow("12m", TODAY);
    const buckets = buildReviewBuckets(series(window.start, window.end), "12m");
    expect(buckets).toHaveLength(13);
    expect(buckets[0]).toMatchObject({ start: "2025-11-30", end: "2025-11-30", label: "N" });
    expect(buckets[1]?.label).toBe("D");
    expect(dates(buckets[1]!.start, buckets[1]!.end)).toHaveLength(31);
    expect(buckets.at(-1)).toMatchObject({ start: "2026-11-01", end: TODAY, label: "N" });
    expect(buckets.map((bucket) => bucket.label).join("")).toBe("NDJFMAMJJASON");
  });
});

describe("calorie balance color", () => {
  it("classifies at or under, slightly over, and way over against a maintain day", () => {
    const settings = plan({ type: "maintain" });
    expect(day({ date: "2026-11-20", eatenKcal: 2000 }, settings).tone).toBe("green");
    expect(day({ date: "2026-11-20", eatenKcal: 2001 }, settings)).toMatchObject({ overKcal: 1, tone: "yellow" });
    expect(day({ date: "2026-11-20", eatenKcal: 2000 + BALANCE_YELLOW_MAX_KCAL }, settings).tone).toBe("yellow");
    expect(day({ date: "2026-11-20", eatenKcal: 2000 + BALANCE_YELLOW_MAX_KCAL + 1 }, settings).tone).toBe("red");
  });

  it("credits actual burn and keeps the target line on the planned consumption", () => {
    const settings = plan({ type: "deficit", amount: 500 });
    const under = day({ date: "2026-11-20", eatenKcal: 1500 }, settings);
    expect(under).toMatchObject({ consumptionTargetKcal: 1500, netKcal: -500, overKcal: 0, tone: "green" });

    const burnedExtra = day({ date: "2026-11-20", eatenKcal: 1700, activeBurnKcal: 200 }, settings);
    expect(burnedExtra.consumptionTargetKcal).toBe(1500);
    expect(burnedExtra.tone).toBe("green");
    expect(burnedExtra.expenditureKcal).toBe(2200);

    const slightly = day({ date: "2026-11-20", eatenKcal: 1600 }, settings);
    expect(slightly).toMatchObject({ overKcal: 100, tone: "yellow" });
  });

  it("uses the planned burn on the line and only actual burn in the color", () => {
    const settings = plan({ type: "deficit", amount: 500, targetBurn: 400 });
    const met = day({ date: "2026-11-20", eatenKcal: 1900, activeBurnKcal: 400 }, settings);
    expect(met).toMatchObject({ consumptionTargetKcal: 1900, overKcal: 0, tone: "green" });

    const missedBurn = day({ date: "2026-11-20", eatenKcal: 1900, activeBurnKcal: 0 }, settings);
    expect(missedBurn.consumptionTargetKcal).toBe(1900);
    expect(missedBurn).toMatchObject({ overKcal: 400, tone: "red" });

    expect(day({ date: "2026-11-20", eatenKcal: 1750 }, settings).tone).toBe("yellow");
    expect(day({ date: "2026-11-20", eatenKcal: 1751 }, settings).tone).toBe("red");
  });

  it("treats a 0 kcal fast day from eaten versus the allowance and ignores burn", () => {
    const settings = plan({ type: "fast" });
    const clean = day({ date: "2026-11-20", eatenKcal: 0, activeBurnKcal: 800 }, settings);
    expect(clean).toMatchObject({ fast: true, consumptionTargetKcal: 0, overKcal: 0, tone: "green" });
    expect(day({ date: "2026-11-20", eatenKcal: 250, activeBurnKcal: 800 }, settings)).toMatchObject({ overKcal: 250, tone: "yellow" });
    expect(day({ date: "2026-11-20", eatenKcal: 251, activeBurnKcal: 800 }, settings).tone).toBe("red");

    const allowance = { ...settings, fastAllowanceKcal: 200 };
    expect(day({ date: "2026-11-20", eatenKcal: 200 }, allowance).tone).toBe("green");
    expect(day({ date: "2026-11-20", eatenKcal: 201 }, allowance).tone).toBe("yellow");
  });

  it("uses a stored past snapshot and the current plan for today", () => {
    const settings = plan({ type: "maintain" });
    const stored = snapshotForDate(plan({ type: "fast" }), "2026-11-28");
    const past = day({ date: "2026-11-28", eatenKcal: 40, storedSnapshot: stored }, settings);
    expect(past.fast).toBe(true);
    expect(past.tone).toBe("yellow");

    const today = day({ date: TODAY, eatenKcal: 2000, storedSnapshot: stored }, settings);
    expect(today.fast).toBe(false);
    expect(today).toMatchObject({ consumptionTargetKcal: 2000, tone: "green" });
  });

  it("averages net across days with data and colors the header from that average", () => {
    const settings = plan({ type: "maintain" });
    const logged = day({ date: "2026-11-20", eatenKcal: 1800 }, settings);
    const empty = dates("2026-11-21", "2026-11-26").map((date) => day({ date }, settings));
    const summary = balanceSummary([logged, ...empty]);
    expect(summary.avgNetKcal).toBe(-200);
    expect(summary.onTarget).toBe(true);
    expect(formatBalanceStat(summary.avgNetKcal)).toBe("Avg -200 kcal/day");

    const over = balanceSummary([day({ date: "2026-11-20", eatenKcal: 2300 }, settings)]);
    expect(over.tone).toBe("red");
    expect(formatBalanceStat(over.avgNetKcal)).toBe("Avg +300 kcal/day");

    const none = balanceSummary(empty);
    expect(none).toMatchObject({ avgNetKcal: 0, onTarget: true });
    expect(formatBalanceStat(0)).toBe("Avg 0 kcal/day");
  });

  it("colors a weekly bucket from logged days and averages bar height across the week", () => {
    const settings = plan({ type: "maintain" });
    const days = dates("2026-11-01", "2026-11-07").map((date, index) =>
      day({ date, eatenKcal: index === 6 ? 3000 : 0 }, settings),
    );
    const [bucket] = buildReviewBuckets(days, "3m");
    expect(bucket?.eatenKcal).toBeCloseTo(3000 / 7);
    expect(bucket?.tone).toBe("red");
    expect(bucket?.expenditureKcal).toBe(2000);
  });
});

describe("food consumption", () => {
  it("scales protein, carb, and fat calories onto the eaten total", () => {
    const matched = macroCalorieSegments(100, 100, 100, 1700);
    expect(matched).toEqual({ proteinKcal: 400, carbsKcal: 400, fatKcal: 900 });

    const scaled = macroCalorieSegments(134, 210, 60, 1890);
    expect(scaled.proteinKcal + scaled.carbsKcal + scaled.fatKcal).toBeCloseTo(1890);
    expect(scaled.proteinKcal / scaled.carbsKcal).toBeCloseTo((134 * 4) / (210 * 4));

    expect(macroCalorieSegments(10, 10, 10, 0)).toEqual({ proteinKcal: 0, carbsKcal: 0, fatKcal: 0 });
    expect(macroCalorieSegments(0, 0, 0, 400)).toEqual({ proteinKcal: 0, carbsKcal: 0, fatKcal: 0 });
  });

  it("averages kcal, protein, and carbs over days with food", () => {
    const settings = plan({ type: "maintain" });
    const summary = foodSummary([
      day({ date: "2026-11-20", eatenKcal: 2000, proteinG: 100, carbsG: 200, fatG: 40 }, settings),
      day({ date: "2026-11-21", eatenKcal: 1000, proteinG: 50, carbsG: 100, fatG: 20 }, settings),
      day({ date: "2026-11-22" }, settings),
    ]);
    expect(summary).toEqual({ avgKcal: 1500, avgProteinG: 75, avgCarbsG: 150 });
    expect(formatFoodStat(summary.avgKcal)).toBe("Avg 1,500 kcal");
    expect(foodSummary([day({ date: "2026-11-22" }, settings)])).toEqual({ avgKcal: 0, avgProteinG: 0, avgCarbsG: 0 });
  });

  it("averages protein, carbs, and fat across days that reach half of baseline", () => {
    const settings = plan({ type: "maintain" });
    const window = reviewWindow("7d", "2026-11-22");
    expect(window).toEqual({ span: "7d", start: "2026-11-16", end: "2026-11-22" });
    const averages = foodMacroAverages(
      [
        day({ date: "2026-11-20", eatenKcal: 1800, proteinG: 120, carbsG: 150, fatG: 40 }, settings),
        day({ date: "2026-11-21", eatenKcal: 2200, proteinG: 80, carbsG: 210, fatG: 70 }, settings),
        day({ date: "2026-11-22", eatenKcal: 1000, proteinG: 60, carbsG: 90, fatG: 30 }, settings),
        day({ date: "2026-11-15", eatenKcal: 2000, proteinG: 0, carbsG: 0, fatG: 0 }, settings),
      ],
      window,
    );
    expect(averages.days).toBe(3);
    expect(averages.avgProteinG).toBeCloseTo(260 / 3);
    expect(averages.avgCarbsG).toBe(150);
    expect(averages.avgFatG).toBeCloseTo(140 / 3);
    expect(formatFoodMacroLine(averages)).toBe("Avg P 87g · C 150g · F 47g");
    expect(averages.avgProteinG).not.toBeNaN();
  });

  it("drops days under half of baseline, including empty and partial days, and keeps a day at half", () => {
    const settings = plan({ type: "maintain" });
    const window = reviewWindow("7d", "2026-11-22");
    const unlogged = day({ date: "2026-11-18", eatenKcal: 0, proteinG: 10, carbsG: 10, fatG: 10 }, settings);
    const partial = day({ date: "2026-11-19", eatenKcal: 999, proteinG: 200, carbsG: 200, fatG: 200 }, settings);
    const half = day({ date: "2026-11-20", eatenKcal: 1000, proteinG: 40, carbsG: 50, fatG: 20 }, settings);
    const justOver = day({ date: "2026-11-21", eatenKcal: 1001, proteinG: 50, carbsG: 60, fatG: 30 }, settings);
    const full = day({ date: "2026-11-22", eatenKcal: 2500, proteinG: 90, carbsG: 100, fatG: 40 }, settings);
    expect(unlogged.baselineKcal).toBe(2000);
    expect(countsForFoodMacroAverage(unlogged.eatenKcal, unlogged.baselineKcal)).toBe(false);
    expect(countsForFoodMacroAverage(partial.eatenKcal, partial.baselineKcal)).toBe(false);
    expect(countsForFoodMacroAverage(half.eatenKcal, half.baselineKcal)).toBe(true);
    expect(countsForFoodMacroAverage(999.4, 2000)).toBe(false);
    expect(day({ date: "2026-11-20", eatenKcal: 999.6 }, settings).eatenKcal).toBe(1000);

    const averages = foodMacroAverages([unlogged, partial, half, justOver, full], window);
    expect(averages).toEqual({ days: 3, avgProteinG: 60, avgCarbsG: 70, avgFatG: 30 });

    const oddBaseline = foodMacroAverages(
      [
        { date: "2026-11-20", eatenKcal: 1000, proteinG: 80, carbsG: 80, fatG: 80, baselineKcal: 2001 },
        { date: "2026-11-21", eatenKcal: 1001, proteinG: 40, carbsG: 20, fatG: 10, baselineKcal: 2001 },
      ],
      window,
    );
    expect(oddBaseline).toEqual({ days: 1, avgProteinG: 40, avgCarbsG: 20, avgFatG: 10 });

    const deficit = plan({ type: "deficit", amount: 500 });
    const belowBaseline = day({ date: "2026-11-20", eatenKcal: 900, proteinG: 30, carbsG: 40, fatG: 20 }, deficit);
    expect(belowBaseline).toMatchObject({ baselineKcal: 2000, consumptionTargetKcal: 1500 });
    expect(countsForFoodMacroAverage(belowBaseline.eatenKcal, belowBaseline.baselineKcal)).toBe(false);
    const met = day({ date: "2026-11-21", eatenKcal: 1000, proteinG: 70, carbsG: 90, fatG: 30 }, deficit);
    expect(foodMacroAverages([belowBaseline, met], window)).toEqual({ days: 1, avgProteinG: 70, avgCarbsG: 90, avgFatG: 30 });
  });

  it("returns a dash and no NaN when no day qualifies", () => {
    const settings = plan({ type: "maintain" });
    const window = reviewWindow("7d", "2026-11-22");
    const none = foodMacroAverages(
      [
        day({ date: "2026-11-20", eatenKcal: 0, proteinG: 10, carbsG: 10, fatG: 10 }, settings),
        day({ date: "2026-11-21", eatenKcal: 400, proteinG: 30, carbsG: 40, fatG: 15 }, settings),
      ],
      window,
    );
    expect(none).toEqual({ days: 0, avgProteinG: null, avgCarbsG: null, avgFatG: null });
    expect(formatFoodMacroLine(none)).toBe("Avg P — · C — · F —");
    expect(formatFoodMacroGrams(null)).toBe("—");
    expect(formatFoodMacroGrams(Number.NaN)).toBe("—");
    expect(formatFoodMacroLine({ days: 0, avgProteinG: Number.NaN, avgCarbsG: Number.NaN, avgFatG: Number.NaN })).toBe(
      "Avg P — · C — · F —",
    );
    expect(foodMacroAverages([], window)).toEqual(none);

    const guarded = foodMacroAverages(
      [
        { date: "2026-11-20", eatenKcal: 1800, proteinG: 100, carbsG: 100, fatG: 40, baselineKcal: 0 },
        { date: "2026-11-21", eatenKcal: 1800, proteinG: 100, carbsG: 100, fatG: 40, baselineKcal: -50 },
        { date: "2026-11-22", eatenKcal: Number.NaN, proteinG: 100, carbsG: 100, fatG: 40, baselineKcal: 2000 },
      ],
      window,
    );
    expect(guarded.days).toBe(0);
    expect(guarded.avgProteinG).toBeNull();
    expect([guarded.avgProteinG, guarded.avgCarbsG, guarded.avgFatG].some((value) => typeof value === "number" && Number.isNaN(value))).toBe(
      false,
    );

    const zeroBaseline = {
      ...snapshotForDate(plan({ type: "maintain" }), "2026-11-20"),
      maintenanceCalories: 0,
    };
    const cleared = day({ date: "2026-11-20", eatenKcal: 1500, proteinG: 80, carbsG: 80, fatG: 40, storedSnapshot: zeroBaseline }, settings);
    expect(cleared.baselineKcal).toBe(0);
    expect(foodMacroAverages([cleared], window).avgFatG).toBeNull();

    const finiteMacros = foodMacroAverages(
      [
        { date: "2026-11-20", eatenKcal: 2000, proteinG: Number.NaN, carbsG: 100, fatG: 40, baselineKcal: 2000 },
        { date: "2026-11-21", eatenKcal: 2000, proteinG: 80, carbsG: 120, fatG: 20, baselineKcal: 2000 },
      ],
      window,
    );
    expect(finiteMacros.avgProteinG).toBe(40);
    expect(Number.isNaN(finiteMacros.avgProteinG)).toBe(false);
  });

  it("uses each local day's baseline and stays on calendar dates", () => {
    const current = plan({ type: "maintain" }, 2400);
    const window = reviewWindow("30d", TODAY);
    expect(window.start).toBe("2026-10-31");
    const pastLow: DayPlanSnapshot = {
      ...snapshotForDate(plan({ type: "maintain" }, 1800), "2026-11-20"),
      maintenanceCalories: 1800,
    };
    const pastHigh: DayPlanSnapshot = {
      ...snapshotForDate(plan({ type: "maintain" }, 3000), "2026-11-21"),
      maintenanceCalories: 3000,
    };
    const todayStored: DayPlanSnapshot = {
      ...snapshotForDate(plan({ type: "maintain" }, 1000), TODAY),
      maintenanceCalories: 1000,
    };
    const low = day({ date: "2026-11-20", eatenKcal: 900, proteinG: 45, carbsG: 80, fatG: 20, storedSnapshot: pastLow }, current);
    const high = day({ date: "2026-11-21", eatenKcal: 1400, proteinG: 100, carbsG: 120, fatG: 50, storedSnapshot: pastHigh }, current);
    const today = day({ date: TODAY, eatenKcal: 1200, proteinG: 55, carbsG: 70, fatG: 25, storedSnapshot: todayStored }, current);
    expect(low.baselineKcal).toBe(1800);
    expect(high.baselineKcal).toBe(3000);
    expect(today.baselineKcal).toBe(2400);
    expect(countsForFoodMacroAverage(low.eatenKcal, low.baselineKcal)).toBe(true);
    expect(countsForFoodMacroAverage(high.eatenKcal, high.baselineKcal)).toBe(false);
    expect(countsForFoodMacroAverage(today.eatenKcal, today.baselineKcal)).toBe(true);

    const outside = day({ date: "2026-10-30", eatenKcal: 3000, proteinG: 400, carbsG: 400, fatG: 400 }, current);
    const averages = foodMacroAverages([low, high, today, outside], window);
    expect(averages).toEqual({ days: 2, avgProteinG: 50, avgCarbsG: 75, avgFatG: 22.5 });

    const spring = reviewWindow("7d", "2026-03-09");
    expect(spring).toEqual({ span: "7d", start: "2026-03-03", end: "2026-03-09" });
    expect(eachCalendarDate("2026-03-07", "2026-03-09")).toEqual(["2026-03-07", "2026-03-08", "2026-03-09"]);
    const springDays = [
      { date: "2026-03-07", eaten: 1000, baseline: 2000, protein: 40, carbs: 50, fat: 20 },
      { date: "2026-03-08", eaten: 799, baseline: 1600, protein: 99, carbs: 99, fat: 99 },
      { date: "2026-03-09", eaten: 1200, baseline: 2400, protein: 80, carbs: 70, fat: 30 },
    ].map(({ date, eaten, baseline, protein, carbs, fat }) => {
      const stored: DayPlanSnapshot = {
        ...snapshotForDate(plan({ type: "maintain" }, baseline), date),
        maintenanceCalories: baseline,
      };
      return day({ date, eatenKcal: eaten, proteinG: protein, carbsG: carbs, fatG: fat, storedSnapshot: stored }, plan({ type: "maintain" }, 2000));
    });
    expect(springDays.map((entry) => entry.date)).toEqual(["2026-03-07", "2026-03-08", "2026-03-09"]);
    expect(springDays.map((entry) => entry.baselineKcal)).toEqual([2000, 1600, 2400]);
    const stamped = {
      date: "2026-03-08T00:00:00.000Z",
      eatenKcal: 5000,
      proteinG: 500,
      carbsG: 500,
      fatG: 500,
      baselineKcal: 2000,
    };
    const before = day({ date: "2026-03-02", eatenKcal: 2000, proteinG: 1, carbsG: 1, fatG: 1 }, plan({ type: "maintain" }));
    const springAverage = foodMacroAverages([...springDays, stamped, before], spring);
    expect(springAverage).toEqual({ days: 2, avgProteinG: 60, avgCarbsG: 60, avgFatG: 25 });
    expect(foodMacroAverages(springDays, { start: "2026-03-09", end: "2026-03-07" }).days).toBe(0);
    expect(foodMacroAverages(springDays, { start: "not-a-date", end: "2026-03-09" })).toEqual({
      days: 0,
      avgProteinG: null,
      avgCarbsG: null,
      avgFatG: null,
    });
  });
});

describe("energy burn", () => {
  it("stacks maintenance baseline under active burn and labels active burn on 7d only", () => {
    const settings = plan({ type: "maintain" });
    const days = [
      day({ date: "2026-11-01", activeBurnKcal: 0 }, settings),
      day({ date: "2026-11-02", activeBurnKcal: 180 }, settings),
      day({ date: "2026-11-03", activeBurnKcal: 180 }, settings),
    ];
    const summary = energySummary(days);
    expect(summary.baselineKcal).toBe(2000);
    expect(summary.avgKcal).toBeCloseTo(2000 + 120);
    expect(formatEnergyStat(summary.avgKcal)).toBe("Avg 2,120 kcal");

    const week = buildReviewBuckets(days, "7d");
    expect(week.map((bucket) => bucket.baselineKcal)).toEqual([2000, 2000, 2000]);
    expect(week.map((bucket) => bucket.activeBurnKcal)).toEqual([0, 180, 180]);
    expect(week.map((bucket) => bucket.expenditureKcal)).toEqual([2000, 2180, 2180]);
    expect(week.map((bucket) => bucket.activeLabel)).toEqual([null, "+180", "+180"]);
    expect(buildReviewBuckets(days, "30d").every((bucket) => bucket.activeLabel == null)).toBe(true);
  });

  it("keeps a past day's baseline when maintenance was different", () => {
    const current = plan({ type: "maintain" }, 2100);
    const stored: DayPlanSnapshot = {
      ...snapshotForDate(plan({ type: "maintain" }, 2000), "2026-11-01"),
      maintenanceCalories: 2000,
    };
    const past = day({ date: "2026-11-01", activeBurnKcal: 150, storedSnapshot: stored }, current);
    expect(past.baselineKcal).toBe(2000);
    expect(past.expenditureKcal).toBe(2150);
    expect(day({ date: TODAY, activeBurnKcal: 100, storedSnapshot: stored }, current).baselineKcal).toBe(2100);
  });
});

describe("weight", () => {
  const lb = (pounds: number) => pounds / kgToLb(1);

  it("converts kilograms to pounds and formats 0, 1, and several weigh-ins", () => {
    expect(kgToLb(1)).toBeCloseTo(2.2046226218);
    expect(formatWeightHeader([])).toBe("No weigh-ins");
    expect(formatWeightHeader([{ weightKg: null }, { weightKg: null }])).toBe("No weigh-ins");
    expect(formatWeightHeader([{ weightKg: lb(162.4) }])).toBe("162.4 lb");
    expect(formatWeightHeader([{ weightKg: lb(162.4) }, { weightKg: null }, { weightKg: lb(161.8) }])).toBe(
      "162.4 → 161.8 lb (-0.6)",
    );
    expect(formatWeightHeader([{ weightKg: lb(161.8) }, { weightKg: lb(162.4) }])).toBe("161.8 → 162.4 lb (+0.6)");
    expect(formatWeightHeader([{ weightKg: lb(162.4) }, { weightKg: lb(162.4) }])).toBe("162.4 → 162.4 lb (0.0)");
  });

  it("draws a solid line between neighbors and a dashed line across missing weigh-ins", () => {
    expect(weightSegments([70, 71, null, 72, 73, null, null, 74])).toEqual([
      { fromIndex: 0, toIndex: 1, dashed: false },
      { fromIndex: 1, toIndex: 3, dashed: true },
      { fromIndex: 3, toIndex: 4, dashed: false },
      { fromIndex: 4, toIndex: 7, dashed: true },
    ]);
    expect(weightSegments([null, null])).toEqual([]);
    expect(weightSegments([70])).toEqual([]);
    expect(weightSegments([70, null, 72])).toEqual([{ fromIndex: 0, toIndex: 2, dashed: true }]);
  });

  it("averages weigh-ins inside a week and bridges a week with none", () => {
    const settings = plan({ type: "maintain" });
    const first = dates("2026-11-01", "2026-11-07").map((date, index) =>
      day({ date, weightKg: index === 0 ? 70 : index === 2 ? 72 : null }, settings),
    );
    const gap = dates("2026-11-08", "2026-11-14").map((date) => day({ date }, settings));
    const last = dates("2026-11-15", "2026-11-21").map((date, index) => day({ date, weightKg: index === 6 ? 69 : null }, settings));
    const buckets = buildReviewBuckets([...first, ...gap, ...last], "3m");
    expect(buckets.map((bucket) => bucket.weightKg)).toEqual([71, null, 69]);
    expect(weightSegments(buckets.map((bucket) => bucket.weightKg))).toEqual([{ fromIndex: 0, toIndex: 2, dashed: true }]);
    expect(formatWeightHeader([...first, ...gap, ...last])).toBe("154.3 → 152.1 lb (-2.2)");
  });
});
