import { describe, expect, it } from "vitest";
import { addCalendarDays } from "./caloriePlan";
import {
  RESTING_ESTIMATE_LOOKBACK_DAYS,
  estimateRestingMaintenance,
  mergeRestingEnergyDays,
  type RestingEnergyDay,
} from "./restingEnergyEstimate";

const TODAY = "2026-11-29";

function day(offset: number, restingKcal: number | null): RestingEnergyDay {
  return { date: addCalendarDays(TODAY, offset), restingKcal };
}

function series(fromOffset: number, toOffset: number, kcal: number): RestingEnergyDay[] {
  const start = Math.min(fromOffset, toOffset);
  const end = Math.max(fromOffset, toOffset);
  const days: RestingEnergyDay[] = [];
  for (let offset = start; offset <= end; offset += 1) days.push(day(offset, kcal));
  return days;
}

describe("resting energy maintenance estimate", () => {
  it("excludes today and non-positive days", () => {
    const estimate = estimateRestingMaintenance({
      today: TODAY,
      days: [day(0, 9000), day(-1, 0), day(-2, null), day(-3, -40), day(-4, Number.NaN), day(-5, Number.POSITIVE_INFINITY), day(-6, 1810)],
    });
    expect(estimate).toMatchObject({
      status: "ready",
      maintenanceKcal: 1810,
      daysUsed: 1,
      outliersExcluded: 0,
      message: "Average daily Resting Energy from 1 day.",
    });
  });

  it("keeps normal day-to-day resting energy variance", () => {
    const estimate = estimateRestingMaintenance({
      today: TODAY,
      days: [...series(-20, -1, 1700), day(-4, 1500), day(-9, 1900)],
    });
    expect(estimate).toMatchObject({
      status: "ready",
      maintenanceKcal: 1700,
      daysUsed: 20,
      outliersExcluded: 0,
      message: "Average daily Resting Energy from 20 days.",
    });
  });

  it("removes a low partial day and a high sync spike", () => {
    const estimate = estimateRestingMaintenance({
      today: TODAY,
      days: [...series(-20, -1, 1700), day(-3, 4900), day(-8, 280)],
    });
    expect(estimate).toMatchObject({
      status: "ready",
      maintenanceKcal: 1700,
      daysUsed: 18,
      outliersExcluded: 2,
      message: "Average daily Resting Energy from 18 days. 2 outliers left out.",
    });
  });

  it("keeps a wide real spread and still drops a partial day", () => {
    const spread = [1400, 1500, 1600, 1700, 1800, 1900, 2000, 2200];
    const estimate = estimateRestingMaintenance({
      today: TODAY,
      days: [...spread.map((kcal, index) => day(-1 - index, kcal)), day(-12, 500)],
    });
    expect(estimate).toMatchObject({
      status: "ready",
      maintenanceKcal: 1763,
      daysUsed: 8,
      outliersExcluded: 1,
      message: "Average daily Resting Energy from 8 days. 1 outlier left out.",
    });
  });

  it("averages the most recent 30 valid days when more exist", () => {
    const estimate = estimateRestingMaintenance({
      today: TODAY,
      days: [...series(-50, -31, 1750), ...series(-30, -1, 1600)],
    });
    expect(estimate).toMatchObject({
      status: "ready",
      maintenanceKcal: 1600,
      daysUsed: 30,
      outliersExcluded: 0,
      message: "Average daily Resting Energy from 30 days.",
    });
  });

  it("fills the 30 days from older valid days when a recent day is an outlier", () => {
    const estimate = estimateRestingMaintenance({
      today: TODAY,
      days: [...series(-31, -1, 1700), day(-1, 5000)],
    });
    expect(estimate).toMatchObject({
      status: "ready",
      maintenanceKcal: 1700,
      daysUsed: 30,
      outliersExcluded: 1,
      message: "Average daily Resting Energy from 30 days. 1 outlier left out.",
    });
  });

  it("uses fewer than 30 days when that is all the valid data", () => {
    const estimate = estimateRestingMaintenance({
      today: TODAY,
      days: series(-12, -1, 1810),
    });
    expect(estimate).toMatchObject({
      status: "ready",
      maintenanceKcal: 1810,
      daysUsed: 12,
      outliersExcluded: 0,
      message: "Average daily Resting Energy from 12 days.",
    });
  });

  it("reports an empty estimate when nothing valid is left", () => {
    const estimate = estimateRestingMaintenance({
      today: TODAY,
      days: [day(0, 1800), day(-1, 0), day(-2, null), day(-RESTING_ESTIMATE_LOOKBACK_DAYS - 1, 2000), { date: "not-a-date", restingKcal: 1800 }],
    });
    expect(estimate).toEqual({
      status: "empty",
      maintenanceKcal: null,
      daysUsed: 0,
      outliersExcluded: 0,
      message: "No Apple Health Resting Energy found for completed days.",
    });
  });

  it("rounds the average to the nearest kcal", () => {
    expect(estimateRestingMaintenance({ today: TODAY, days: [day(-1, 1700), day(-2, 1701)] }).maintenanceKcal).toBe(1701);
    expect(estimateRestingMaintenance({ today: TODAY, days: [day(-1, 1000), day(-2, 1000), day(-3, 1001)] }).maintenanceKcal).toBe(1000);
    expect(estimateRestingMaintenance({ today: TODAY, days: [day(-1, 1699.4)] }).maintenanceKcal).toBe(1699);
    expect(estimateRestingMaintenance({ today: TODAY, days: [day(-1, 1699.5)] }).maintenanceKcal).toBe(1700);
  });

  it("ignores timestamp strings and days outside the lookback", () => {
    const inside = day(-RESTING_ESTIMATE_LOOKBACK_DAYS, 1550);
    const outside = day(-RESTING_ESTIMATE_LOOKBACK_DAYS - 1, 9000);
    const estimate = estimateRestingMaintenance({
      today: TODAY,
      days: [inside, outside, { date: `${inside.date}T00:00:00.000Z`, restingKcal: 9000 }],
    });
    expect(estimate).toMatchObject({ status: "ready", maintenanceKcal: 1550, daysUsed: 1, outliersExcluded: 0 });
  });

  it("does not drop either point in a two-day sample, and does drop a partial day once a third day agrees", () => {
    const two = estimateRestingMaintenance({ today: TODAY, days: [day(-1, 400), day(-2, 1800)] });
    expect(two).toMatchObject({ maintenanceKcal: 1100, daysUsed: 2, outliersExcluded: 0 });

    const partial = estimateRestingMaintenance({ today: TODAY, days: [day(-1, 1700), day(-2, 1700), day(-3, 200)] });
    expect(partial).toMatchObject({
      maintenanceKcal: 1700,
      daysUsed: 2,
      outliersExcluded: 1,
      message: "Average daily Resting Energy from 2 days. 1 outlier left out.",
    });

    const spread = estimateRestingMaintenance({ today: TODAY, days: [day(-1, 1500), day(-2, 1700), day(-3, 1900)] });
    expect(spread).toMatchObject({ maintenanceKcal: 1700, daysUsed: 3, outliersExcluded: 0 });
  });

  it("keeps the last positive sample when a date is repeated", () => {
    const yesterday = day(-1, 1000);
    const estimate = estimateRestingMaintenance({
      today: TODAY,
      days: [yesterday, { date: yesterday.date, restingKcal: 0 }, { date: yesterday.date, restingKcal: 1820 }],
    });
    expect(estimate.maintenanceKcal).toBe(1820);
  });
});

describe("merge resting energy days", () => {
  it("lets a positive live sample replace a saved day without erasing one with a zero", () => {
    const merged = mergeRestingEnergyDays(
      [
        { date: "2026-11-01", restingKcal: 1700 },
        { date: "2026-11-02", restingKcal: 1710 },
      ],
      [
        { date: "2026-11-01", restingKcal: 0 },
        { date: "2026-11-02", restingKcal: 1825 },
        { date: "2026-11-03", restingKcal: 1600 },
        { date: "2026-11-04", restingKcal: null },
      ],
    );
    expect(merged).toEqual([
      { date: "2026-11-01", restingKcal: 1700 },
      { date: "2026-11-02", restingKcal: 1825 },
      { date: "2026-11-03", restingKcal: 1600 },
      { date: "2026-11-04", restingKcal: null },
    ]);
  });
});
