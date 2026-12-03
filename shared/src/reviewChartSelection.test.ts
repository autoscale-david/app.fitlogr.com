import { describe, expect, it } from "vitest";
import { applyDayPlan, defaultCaloriePlan, type CaloriePlanSettings, type DayPlan } from "./caloriePlan";
import { buildReviewBuckets, buildReviewDay, type ReviewDaySource } from "./reviewCharts";
import {
  CHART_SCRUB_ACTIVATE_X,
  CHART_SCRUB_FAIL_Y,
  ENERGY_PLOT_GUTTER,
  chartGestureDecision,
  formatReviewSelectionDate,
  formatReviewSelectionLine,
  formatReviewSelectionMetric,
  formatReviewSelectionWeight,
  localPointerX,
  nearestReviewBucketIndex,
  placeReviewOverlay,
  reduceReviewSelection,
  reviewBucketAnchorX,
  reviewSelectionCopy,
  reviewSelectionLogDate,
  shouldPlaySelectionHaptic,
  shouldSelectionHaptic,
  type ReviewSelectionBucket,
} from "./reviewChartSelection";

const TODAY = "2026-11-29";

function plan(day: DayPlan, maintenance = 2000): CaloriePlanSettings {
  return applyDayPlan(defaultCaloriePlan(maintenance, "2020-01-01"), { planType: "daily" }, day);
}

function day(partial: Partial<ReviewDaySource> & { date: string }) {
  return buildReviewDay({
    today: TODAY,
    eatenKcal: 0,
    proteinG: 0,
    carbsG: 0,
    fatG: 0,
    activeBurnKcal: 0,
    weightKg: null,
    settings: plan({ type: "maintain" }),
    storedSnapshot: null,
    ...partial,
  });
}

function bucket(partial: Partial<ReviewSelectionBucket> = {}): ReviewSelectionBucket {
  return {
    start: "2026-11-18",
    end: "2026-11-18",
    eatenKcal: 4500,
    expenditureKcal: 2200,
    tone: "red",
    weightKg: 78.2,
    ...partial,
  };
}

describe("nearest review bucket", () => {
  const width = 280;
  const count = 7;

  it("selects the bucket whose center is nearest and clamps the ends", () => {
    expect(nearestReviewBucketIndex(20, count, width)).toBe(0);
    expect(nearestReviewBucketIndex(60, count, width)).toBe(1);
    expect(nearestReviewBucketIndex(140, count, width)).toBe(3);
    expect(nearestReviewBucketIndex(260, count, width)).toBe(6);
    expect(nearestReviewBucketIndex(-40, count, width)).toBe(0);
    expect(nearestReviewBucketIndex(0, count, width)).toBe(0);
    expect(nearestReviewBucketIndex(10_000, count, width)).toBe(6);
  });

  it("gives the boundary between two buckets to the later one", () => {
    expect(nearestReviewBucketIndex(39.9, count, width)).toBe(0);
    expect(nearestReviewBucketIndex(40, count, width)).toBe(1);
  });

  it("uses the energy gutter so a tap in the label column selects the first bar", () => {
    const plot = 318;
    expect(ENERGY_PLOT_GUTTER).toBe(38);
    expect(nearestReviewBucketIndex(10, count, plot, ENERGY_PLOT_GUTTER)).toBe(0);
    expect(nearestReviewBucketIndex(38 + 20, count, plot, ENERGY_PLOT_GUTTER)).toBe(0);
    expect(nearestReviewBucketIndex(38 + 140, count, plot, ENERGY_PLOT_GUTTER)).toBe(3);
    expect(nearestReviewBucketIndex(38 + 260, count, plot, ENERGY_PLOT_GUTTER)).toBe(6);
    expect(reviewBucketAnchorX(3, count, plot, ENERGY_PLOT_GUTTER)).toBe(38 + 140);
  });

  it("returns the anchor at the center of the chosen bucket", () => {
    for (let index = 0; index < count; index += 1) {
      const anchor = reviewBucketAnchorX(index, count, width);
      expect(anchor).toBe((index + 0.5) * (width / count));
      expect(nearestReviewBucketIndex(anchor ?? -1, count, width)).toBe(index);
    }
  });

  it("rejects an empty plot, a bad width, and a non-finite pointer", () => {
    expect(nearestReviewBucketIndex(10, 0, width)).toBeNull();
    expect(nearestReviewBucketIndex(10, -1, width)).toBeNull();
    expect(nearestReviewBucketIndex(10, 4, 0)).toBeNull();
    expect(nearestReviewBucketIndex(10, 4, ENERGY_PLOT_GUTTER, ENERGY_PLOT_GUTTER)).toBeNull();
    expect(nearestReviewBucketIndex(Number.NaN, 4, width)).toBeNull();
    expect(reviewBucketAnchorX(-1, count, width)).toBeNull();
    expect(reviewBucketAnchorX(count, count, width)).toBeNull();
  });

  it("reads touch locationX ahead of a mouse offsetX", () => {
    expect(localPointerX({ locationX: 12, offsetX: 40 })).toBe(12);
    expect(localPointerX({ offsetX: 40 })).toBe(40);
    expect(localPointerX({ locationX: Number.NaN, offsetX: 8 })).toBe(8);
    expect(localPointerX(undefined)).toBeNull();
    expect(localPointerX({})).toBeNull();
  });
});

describe("overlay clamping", () => {
  it("centers the pill on the anchor when it fits", () => {
    expect(placeReviewOverlay(150, 80, 300)).toEqual({ left: 110, pointer: 40, width: 80 });
  });

  it("clamps the left edge and keeps the pointer on the bar inside the pill", () => {
    const placed = placeReviewOverlay(30, 80, 300);
    expect(placed.left).toBe(0);
    expect(placed.width).toBe(80);
    expect(placed.left + placed.pointer).toBe(30);

    const inset = placeReviewOverlay(10, 80, 300);
    expect(inset.left).toBe(0);
    expect(inset.pointer).toBe(12);
  });

  it("clamps the right edge without letting the pill leave the card", () => {
    const placed = placeReviewOverlay(290, 80, 300);
    expect(placed.left).toBe(220);
    expect(placed.left + placed.width).toBe(300);
    expect(placed.pointer).toBeLessThanOrEqual(80 - 12);
    expect(placed.left + placed.pointer).toBeLessThanOrEqual(300);
  });

  it("keeps the pointer inside the pill when the anchor is at the extreme edge", () => {
    const left = placeReviewOverlay(0, 100, 320);
    const right = placeReviewOverlay(320, 100, 320);
    expect(left.left).toBe(0);
    expect(left.pointer).toBe(12);
    expect(right.left).toBe(220);
    expect(right.pointer).toBe(88);
  });

  it("shrinks a pill that is wider than the chart and stays inside on every anchor", () => {
    const wide = placeReviewOverlay(40, 500, 300);
    expect(wide).toEqual({ left: 0, pointer: 40, width: 300 });
    for (const anchor of [0, 1, 40, 150, 299, 300, 900]) {
      const placed = placeReviewOverlay(anchor, 90, 300);
      expect(placed.left).toBeGreaterThanOrEqual(0);
      expect(placed.left + placed.width).toBeLessThanOrEqual(300);
      expect(placed.pointer).toBeGreaterThanOrEqual(0);
      expect(placed.pointer).toBeLessThanOrEqual(placed.width);
    }
  });

  it("returns a zero placement for a bad measurement", () => {
    expect(placeReviewOverlay(Number.NaN, 80, 300)).toEqual({ left: 0, pointer: 0, width: 0 });
    expect(placeReviewOverlay(10, 80, 0)).toEqual({ left: 0, pointer: 0, width: 0 });
  });
});

describe("scrub versus scroll", () => {
  it("waits until horizontal movement dominates, and gives a vertical drag to the page", () => {
    expect(CHART_SCRUB_ACTIVATE_X).toBe(10);
    expect(CHART_SCRUB_FAIL_Y).toBe(12);
    expect(chartGestureDecision(0, 0)).toBe("pending");
    expect(chartGestureDecision(6, 2)).toBe("pending");
    expect(chartGestureDecision(9, 1)).toBe("pending");
    expect(chartGestureDecision(12, 3)).toBe("scrub");
    expect(chartGestureDecision(-30, 4)).toBe("scrub");
    expect(chartGestureDecision(20, 18)).toBe("scrub");
    expect(chartGestureDecision(3, 14)).toBe("scroll");
    expect(chartGestureDecision(4, -30)).toBe("scroll");
    expect(chartGestureDecision(18, 20)).toBe("scroll");
    expect(chartGestureDecision(Number.NaN, 20)).toBe("pending");
  });
});

describe("selection state", () => {
  it("keeps one chart selected and replaces the previous chart", () => {
    const balance = reduceReviewSelection(null, { type: "select", chart: "balance", index: 2, committed: true });
    const food = reduceReviewSelection(balance, { type: "select", chart: "food", index: 4, committed: true });
    expect(food).toEqual({ chart: "food", index: 4, committed: true });
    expect(reduceReviewSelection(food, { type: "select", chart: "energy", index: 1, committed: false })).toEqual({
      chart: "energy",
      index: 1,
      committed: false,
    });
  });

  it("clears a hover when the pointer leaves and keeps a committed selection", () => {
    const hover = reduceReviewSelection(null, { type: "select", chart: "weight", index: 3, committed: false });
    expect(reduceReviewSelection(hover, { type: "hover-end", chart: "weight" })).toBeNull();
    const stuck = reduceReviewSelection(hover, { type: "select", chart: "weight", index: 3, committed: true });
    expect(reduceReviewSelection(stuck, { type: "hover-end", chart: "weight" })).toEqual(stuck);
    expect(reduceReviewSelection(stuck, { type: "hover-end", chart: "balance" })).toEqual(stuck);
  });

  it("does not turn a committed selection back into a hover on the same bucket", () => {
    const stuck = reduceReviewSelection(null, { type: "select", chart: "balance", index: 2, committed: true });
    expect(reduceReviewSelection(stuck, { type: "select", chart: "balance", index: 2, committed: false })).toBe(stuck);
  });

  it("dismisses on an outside tap and when the range changes", () => {
    const stuck = reduceReviewSelection(null, { type: "select", chart: "food", index: 1, committed: true });
    expect(reduceReviewSelection(stuck, { type: "dismiss" })).toBeNull();
    expect(reduceReviewSelection(stuck, { type: "range-change" })).toBeNull();
    expect(reduceReviewSelection(null, { type: "dismiss" })).toBeNull();
  });

  it("ignores a negative index and ticks only when the committed bucket changes", () => {
    const first = reduceReviewSelection(null, { type: "select", chart: "balance", index: 1, committed: true });
    expect(reduceReviewSelection(first, { type: "select", chart: "balance", index: -1, committed: true })).toBe(first);
    expect(shouldSelectionHaptic(null, first)).toBe(true);
    expect(shouldSelectionHaptic(first, first)).toBe(false);
    const hover = { chart: "balance" as const, index: 2, committed: false };
    expect(shouldSelectionHaptic(first, hover)).toBe(false);
    const next = { chart: "food" as const, index: 1, committed: true };
    expect(shouldSelectionHaptic(first, next)).toBe(true);
    expect(shouldSelectionHaptic(null, null)).toBe(false);
  });
});

describe("selection copy", () => {
  const dayBucket = bucket();

  it("formats calorie balance as a signed single line", () => {
    expect(reviewSelectionCopy("balance", dayBucket, "imperial")).toMatchObject({
      dateLabel: "Nov 18, 2026",
      metricLabel: "+2,300 kcal",
      tone: "red",
      logDate: "2026-11-18",
      line: "Nov 18, 2026 · +2,300 kcal ›",
    });
    expect(formatReviewSelectionMetric("balance", bucket({ eatenKcal: 1150, expenditureKcal: 2000, tone: "green" }), "imperial")).toBe(
      "-850 kcal",
    );
    expect(reviewSelectionCopy("balance", bucket({ eatenKcal: 2200, tone: "green" }), "metric").line).toBe("Nov 18, 2026 · 0 kcal ›");
    expect(reviewSelectionCopy("balance", bucket({ eatenKcal: 2400, expenditureKcal: 2200, tone: "yellow" }), "imperial").tone).toBe(
      "yellow",
    );
  });

  it("formats food, burn, and weight, including a missing weigh-in", () => {
    expect(reviewSelectionCopy("food", dayBucket, "imperial").line).toBe("Nov 18, 2026 · 4,500 kcal ›");
    expect(reviewSelectionCopy("food", bucket({ eatenKcal: 0 }), "imperial").line).toBe("Nov 18, 2026 · 0 kcal ›");
    expect(reviewSelectionCopy("energy", dayBucket, "imperial")).toMatchObject({
      metricLabel: "2,200 kcal",
      tone: "energy",
      line: "Nov 18, 2026 · 2,200 kcal ›",
    });
    expect(formatReviewSelectionWeight(78.2, "imperial")).toBe("172.4 lb");
    expect(formatReviewSelectionWeight(78.2, "metric")).toBe("78.2 kg");
    expect(reviewSelectionCopy("weight", dayBucket, "imperial").line).toBe("Nov 18, 2026 · 172.4 lb ›");
    expect(reviewSelectionCopy("weight", dayBucket, "metric")).toMatchObject({
      metricLabel: "78.2 kg",
      tone: "weight",
      line: "Nov 18, 2026 · 78.2 kg ›",
    });
    expect(reviewSelectionCopy("weight", bucket({ weightKg: null }), "imperial")).toMatchObject({
      metricLabel: "No entry",
      tone: "empty",
      line: "Nov 18, 2026 · No entry ›",
    });
    expect(formatReviewSelectionWeight(Number.NaN, "metric")).toBe("No entry");
  });

  it("keeps every pill on one line", () => {
    const lines = [
      reviewSelectionCopy("balance", dayBucket, "imperial").line,
      reviewSelectionCopy("food", dayBucket, "imperial").line,
      reviewSelectionCopy("energy", dayBucket, "imperial").line,
      reviewSelectionCopy("weight", dayBucket, "metric").line,
      reviewSelectionCopy("weight", bucket({ weightKg: null }), "imperial").line,
    ];
    for (const line of lines) {
      expect(line).not.toContain("\n");
      expect(line.endsWith(" ›")).toBe(true);
      expect(line).toContain(" · ");
    }
  });

  it("shows a week or month range and opens that bucket's first local day", () => {
    const week = bucket({ start: "2026-11-15", end: "2026-11-21" });
    expect(formatReviewSelectionDate(week.start, week.end)).toBe("Nov 15 - Nov 21, 2026");
    expect(reviewSelectionCopy("balance", week, "imperial").line).toBe("Nov 15 - Nov 21, 2026 · +2,300 kcal ›");
    expect(reviewSelectionLogDate(week.start, week.end)).toBe("2026-11-15");

    const year = bucket({ start: "2025-12-28", end: "2026-01-03" });
    expect(formatReviewSelectionDate(year.start, year.end)).toBe("Dec 28, 2025 - Jan 3, 2026");
    expect(reviewSelectionLogDate(year.start, year.end)).toBe("2025-12-28");
    expect(reviewSelectionLogDate("2026-11-18", "2026-11-18")).toBe("2026-11-18");
    expect(reviewSelectionLogDate("not-a-date", "2026-11-18")).toBe("");
    expect(formatReviewSelectionLine("Nov 18, 2026", "+2,300 kcal")).toBe("Nov 18, 2026 · +2,300 kcal ›");
  });

  it("uses the bucket average for 3-month weeks and 12-month months", () => {
    const settings = plan({ type: "maintain" });
    const weekDays = ["2026-11-15", "2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20", "2026-11-21"].map(
      (date, index) =>
        day({
          date,
          eatenKcal: index === 0 ? 1000 : 3000,
          activeBurnKcal: 0,
          weightKg: index === 3 ? 78.2 : null,
          settings,
        }),
    );
    const weeks = buildReviewBuckets(weekDays, "3m");
    expect(weeks).toHaveLength(1);
    const week = weeks[0];
    expect(week?.start).toBe("2026-11-15");
    expect(week?.end).toBe("2026-11-21");
    expect(nearestReviewBucketIndex(4, weeks.length, 280)).toBe(0);
    const food = reviewSelectionCopy("food", week!, "imperial");
    expect(food.dateLabel).toBe("Nov 15 - Nov 21, 2026");
    expect(food.metricLabel).toBe("2,714 kcal");
    expect(food.metricLabel).not.toBe("19,000 kcal");
    expect(food.logDate).toBe("2026-11-15");
    expect(food.line).toBe("Nov 15 - Nov 21, 2026 · 2,714 kcal ›");
    expect(reviewSelectionCopy("weight", week!, "imperial").metricLabel).toBe("172.4 lb");
    expect(reviewSelectionCopy("weight", week!, "metric").metricLabel).toBe("78.2 kg");

    const november = Array.from({ length: 30 }, (_, index) => {
      const date = `2026-11-${String(index + 1).padStart(2, "0")}`;
      return day({ date, eatenKcal: 2200, activeBurnKcal: 200, settings });
    });
    const months = buildReviewBuckets(november, "12m");
    expect(months).toHaveLength(1);
    const month = months[0];
    expect(month?.start).toBe("2026-11-01");
    expect(month?.end).toBe("2026-11-30");
    const burn = reviewSelectionCopy("energy", month!, "metric");
    expect(burn.dateLabel).toBe("Nov 1 - Nov 30, 2026");
    expect(burn.metricLabel).toBe("2,200 kcal");
    expect(burn.logDate).toBe("2026-11-01");
    expect(reviewSelectionCopy("balance", month!, "imperial")).toMatchObject({
      metricLabel: "0 kcal",
      line: "Nov 1 - Nov 30, 2026 · 0 kcal ›",
      logDate: "2026-11-01",
    });
  });

  it("picks the nearer of two week buckets", () => {
    const first = ["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-07"].map((date) =>
      day({ date, eatenKcal: 1000 }),
    );
    const second = ["2026-11-08", "2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-14"].map((date) =>
      day({ date, eatenKcal: 4000 }),
    );
    const buckets = buildReviewBuckets([...first, ...second], "3m");
    expect(buckets.map((item) => item.start)).toEqual(["2026-11-01", "2026-11-08"]);
    const width = 200;
    expect(nearestReviewBucketIndex(40, buckets.length, width)).toBe(0);
    expect(nearestReviewBucketIndex(160, buckets.length, width)).toBe(1);
    expect(reviewSelectionCopy("food", buckets[0]!, "imperial").line).toBe("Nov 1 - Nov 7, 2026 · 1,000 kcal ›");
    expect(reviewSelectionCopy("food", buckets[1]!, "imperial")).toMatchObject({
      logDate: "2026-11-08",
      metricLabel: "4,000 kcal",
      line: "Nov 8 - Nov 14, 2026 · 4,000 kcal ›",
    });
  });
});

describe("selection haptic availability", () => {
  it("stays off without expo-haptics and would be native-only if that package were installed", () => {
    expect(shouldPlaySelectionHaptic("ios")).toBe(false);
    expect(shouldPlaySelectionHaptic("android")).toBe(false);
    expect(shouldPlaySelectionHaptic("web")).toBe(false);
    expect(shouldPlaySelectionHaptic("ios", true)).toBe(true);
    expect(shouldPlaySelectionHaptic("android", true)).toBe(true);
    expect(shouldPlaySelectionHaptic("web", true)).toBe(false);
  });
});
