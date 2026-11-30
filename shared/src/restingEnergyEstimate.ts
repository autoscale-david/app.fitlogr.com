import { addCalendarDays } from "./caloriePlan";

/** Completed local days searched for Resting Energy. Today is never included. */
export const RESTING_ESTIMATE_LOOKBACK_DAYS = 120;
/** Valid days to average. Fewer are used when that is all the data. */
export const RESTING_ESTIMATE_TARGET_DAYS = 30;

/**
 * Recent positive days that define what "normal" Resting Energy is.
 * Older days can still fill the average, but they are judged against this window
 * so a long-ago level does not decide which recent days are outliers.
 */
const FENCE_FIT_DAYS = 60;
/** One or two points are not enough to call either of them an outlier. */
const MIN_FENCE_DAYS = 3;
/** Turns a median absolute deviation into a robust standard deviation. */
const MAD_CONSISTENCY = 1.4826;
/** Keep swings inside this fraction of the median when the sample is very tight. */
const MIN_HALF_FRACTION = 0.25;
const FENCE_SIGMAS = 3;

export interface RestingEnergyDay {
  /** Local calendar date, `YYYY-MM-DD`. Timestamps are ignored so a UTC instant cannot shift the day. */
  date: string;
  restingKcal: number | null;
}

export interface RestingEnergyEstimate {
  status: "ready" | "empty";
  /** Nearest whole kcal, or null when no valid day remains. */
  maintenanceKcal: number | null;
  daysUsed: number;
  outliersExcluded: number;
  message: string;
}

interface Point {
  date: string;
  kcal: number;
}

interface Fence {
  low: number;
  high: number;
}

/**
 * Average daily Resting Energy over the most recent valid completed days.
 * Today, blanks, and non-positive days are dropped. A MAD fence then removes
 * partial-day lows and double-logged spikes. The fence is at least ±25% of the
 * median, so ordinary day-to-day resting energy stays in the average.
 */
export function estimateRestingMaintenance(input: {
  today: string;
  days: readonly RestingEnergyDay[];
  lookbackDays?: number;
  targetDays?: number;
}): RestingEnergyEstimate {
  const lookbackDays = positiveInt(input.lookbackDays, RESTING_ESTIMATE_LOOKBACK_DAYS);
  const targetDays = positiveInt(input.targetDays, RESTING_ESTIMATE_TARGET_DAYS);
  const window = restingEnergyLookback(input.today, lookbackDays);
  const points = positiveDays(input.days, window.start, window.end);
  const kept = excludeOutliers(points);
  const used = kept.slice(-targetDays);
  const outliersExcluded = points.length - kept.length;
  if (used.length === 0) {
    return {
      status: "empty",
      maintenanceKcal: null,
      daysUsed: 0,
      outliersExcluded,
      message: "No Apple Health Resting Energy found for completed days.",
    };
  }
  const total = used.reduce((sum, point) => sum + point.kcal, 0);
  const maintenanceKcal = Math.round(total / used.length);
  return {
    status: "ready",
    maintenanceKcal,
    daysUsed: used.length,
    outliersExcluded,
    message: describeEstimate(used.length, outliersExcluded),
  };
}

/** Inclusive start through exclusive end (`end` is today). Both are local calendar dates. */
export function restingEnergyLookback(today: string, lookbackDays = RESTING_ESTIMATE_LOOKBACK_DAYS): { start: string; end: string } {
  const days = positiveInt(lookbackDays, RESTING_ESTIMATE_LOOKBACK_DAYS);
  return { start: addCalendarDays(today, -days), end: today };
}

/**
 * Live HealthKit samples replace a saved day when they are positive.
 * A zero or blank live sample does not erase resting energy already stored for that date.
 */
export function mergeRestingEnergyDays(local: readonly RestingEnergyDay[], live: readonly RestingEnergyDay[]): RestingEnergyDay[] {
  const byDate = new Map<string, number | null>();
  for (const day of local) byDate.set(day.date, day.restingKcal);
  for (const day of live) {
    const kcal = day.restingKcal;
    if (kcal != null && Number.isFinite(kcal) && kcal > 0) byDate.set(day.date, kcal);
    else if (!byDate.has(day.date)) byDate.set(day.date, kcal);
  }
  return [...byDate.entries()].map(([date, restingKcal]) => ({ date, restingKcal }));
}

function positiveDays(days: readonly RestingEnergyDay[], earliest: string, today: string): Point[] {
  const byDate = new Map<string, number>();
  for (const day of days) {
    const date = localDay(day.date);
    if (!date || date < earliest || date >= today) continue;
    const kcal = day.restingKcal;
    if (kcal == null || !Number.isFinite(kcal) || kcal <= 0) continue;
    byDate.set(date, kcal);
  }
  return [...byDate.entries()]
    .map(([date, kcal]) => ({ date, kcal }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

function excludeOutliers(points: Point[]): Point[] {
  if (points.length < MIN_FENCE_DAYS) return points;
  const fit = points.slice(-FENCE_FIT_DAYS);
  const fence = madFence(fit.map((point) => point.kcal));
  return points.filter((point) => point.kcal >= fence.low && point.kcal <= fence.high);
}

function madFence(values: number[]): Fence {
  const sorted = [...values].sort((a, b) => a - b);
  const median = quantile(sorted, 0.5);
  const deviations = sorted.map((value) => Math.abs(value - median)).sort((a, b) => a - b);
  const mad = quantile(deviations, 0.5);
  const halfWidth = Math.max(FENCE_SIGMAS * MAD_CONSISTENCY * mad, Math.abs(median) * MIN_HALF_FRACTION);
  return { low: median - halfWidth, high: median + halfWidth };
}

/** Hyndman-Fan type 7 (linear). `sorted` must be non-empty and ascending. */
function quantile(sorted: number[], p: number): number {
  if (sorted.length === 1) return sorted[0]!;
  const position = (sorted.length - 1) * p;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const lowerValue = sorted[lower]!;
  if (lower === upper) return lowerValue;
  const weight = position - lower;
  return lowerValue * (1 - weight) + sorted[upper]! * weight;
}

function localDay(value: string): string | null {
  const match = /^(\d{4}-\d{2}-\d{2})$/.exec(value.trim());
  return match?.[1] ?? null;
}

function positiveInt(value: number | undefined, fallback: number): number {
  if (value == null || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.round(value));
}

function describeEstimate(daysUsed: number, outliersExcluded: number): string {
  const days = daysUsed === 1 ? "1 day" : `${daysUsed} days`;
  const base = `Average daily Resting Energy from ${days}.`;
  if (outliersExcluded <= 0) return base;
  const outliers = outliersExcluded === 1 ? "1 outlier" : `${outliersExcluded} outliers`;
  return `${base} ${outliers} left out.`;
}
