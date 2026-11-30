import { describe, expect, it } from "vitest";
import { applyDayPlan, defaultCaloriePlan, snapshotForDate, type CaloriePlanSettings, type DayPlan, type DayPlanSnapshot } from "./caloriePlan";
import {
  BALANCE_YELLOW_MAX_KCAL,
  addCalendarMonths,
  balanceSummary,
  buildReviewBuckets,
  buildReviewDay,
  canStepReviewForward,
  eachCalendarDate,
  energySummary,
  foodSummary,
  formatBalanceStat,
  formatEnergyStat,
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
