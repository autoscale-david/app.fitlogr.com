import { formatFullDate, formatMonthDay, isIsoDate } from "./caloriePlan";
import { formatReviewKcal, formatSignedReviewKcal, kgToLb, type BalanceTone } from "./reviewCharts";
import type { UnitSystem } from "./schemas/auth-units";

/**
 * Hit testing, overlay placement, and copy for Review chart date selection.
 * Dates stay local calendar days: bucket start/end are Y-M-D strings from the
 * review window, never UTC instants.
 */

/** Horizontal movement that starts a scrub. Vertical movement past the fail distance scrolls the page. */
export const CHART_SCRUB_ACTIVATE_X = 10;
export const CHART_SCRUB_FAIL_Y = 12;

/** Left inset of the Energy Burn bars. The baseline label sits in this gutter. */
export const ENERGY_PLOT_GUTTER = 38;

export const REVIEW_CHARTS = ["balance", "food", "energy", "weight"] as const;
export type ReviewChartKind = (typeof REVIEW_CHARTS)[number];

export interface ReviewSelectionBucket {
  start: string;
  end: string;
  eatenKcal: number;
  expenditureKcal: number;
  tone: BalanceTone;
  weightKg: number | null;
}

/**
 * Nearest bucket to a local x, using each bucket's center.
 * `left` skips a gutter (the energy chart). Points outside the plot clamp to the end buckets.
 */
export function nearestReviewBucketIndex(x: number, count: number, width: number, left = 0): number | null {
  if (!Number.isInteger(count) || count <= 0) return null;
  if (!Number.isFinite(x) || !Number.isFinite(width) || !Number.isFinite(left)) return null;
  const span = width - left;
  if (!(span > 0)) return null;
  const index = Math.round((x - left) / (span / count) - 0.5);
  if (!Number.isFinite(index)) return null;
  return Math.min(count - 1, Math.max(0, index));
}

/** Center x of a bucket in the same coordinate space as `nearestReviewBucketIndex`. */
export function reviewBucketAnchorX(index: number, count: number, width: number, left = 0): number | null {
  if (!Number.isInteger(index) || index < 0 || !Number.isInteger(count) || index >= count) return null;
  if (!Number.isFinite(width) || !Number.isFinite(left)) return null;
  const span = width - left;
  if (!(span > 0)) return null;
  return left + (index + 0.5) * (span / count);
}

export interface ReviewOverlayPlacement {
  /** Pill left edge, always inside the chart bounds. */
  left: number;
  /** Pointer center measured from the pill's left edge. */
  pointer: number;
  width: number;
}

/**
 * Center the pill on `anchorX` and keep the whole pill inside `[0, boundsWidth]`.
 * The pointer stays on the anchor, inset from the rounded ends so it stays on the pill.
 */
export function placeReviewOverlay(
  anchorX: number,
  pillWidth: number,
  boundsWidth: number,
  pointerInset = 12,
): ReviewOverlayPlacement {
  if (!Number.isFinite(anchorX) || !Number.isFinite(pillWidth) || !Number.isFinite(boundsWidth) || boundsWidth <= 0) {
    return { left: 0, pointer: 0, width: 0 };
  }
  const width = Math.min(Math.max(pillWidth, 0), boundsWidth);
  const left = clamp(anchorX - width / 2, 0, Math.max(0, boundsWidth - width));
  if (width <= 0) return { left, pointer: 0, width };
  const inset = Math.min(Math.max(pointerInset, 0), width / 2);
  const pointer = clamp(anchorX - left, inset, Math.max(inset, width - inset));
  return { left, pointer, width };
}

/**
 * Straight-line decision for a drag that starts on a chart.
 * Horizontal dominance past the activate distance scrubs. Vertical dominance past the fail distance scrolls.
 */
export function chartGestureDecision(
  dx: number,
  dy: number,
  activateX = CHART_SCRUB_ACTIVATE_X,
  failY = CHART_SCRUB_FAIL_Y,
): "pending" | "scrub" | "scroll" {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return "pending";
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax >= activateX && ax > ay) return "scrub";
  if (ay >= failY && ay >= ax) return "scroll";
  return "pending";
}

/** Local x from a mouse, pointer, or touch event. Touch `locationX` wins over DOM `offsetX`. */
export function localPointerX(point: { locationX?: number; offsetX?: number } | null | undefined): number | null {
  if (!point) return null;
  if (typeof point.locationX === "number" && Number.isFinite(point.locationX)) return point.locationX;
  if (typeof point.offsetX === "number" && Number.isFinite(point.offsetX)) return point.offsetX;
  return null;
}

export interface ReviewChartSelection {
  chart: ReviewChartKind;
  index: number;
  /** A tap or scrub sticks. A mouse hover clears when the pointer leaves. */
  committed: boolean;
}

export type ReviewSelectionAction =
  | { type: "select"; chart: ReviewChartKind; index: number; committed: boolean }
  | { type: "hover-end"; chart: ReviewChartKind }
  | { type: "dismiss" }
  | { type: "range-change" };

/** One chart at a time. Range changes and outside taps clear. Hover-end clears only an uncommitted hover. */
export function reduceReviewSelection(
  current: ReviewChartSelection | null,
  action: ReviewSelectionAction,
): ReviewChartSelection | null {
  switch (action.type) {
    case "dismiss":
    case "range-change":
      return null;
    case "hover-end":
      if (current?.chart === action.chart && !current.committed) return null;
      return current;
    case "select": {
      if (!Number.isInteger(action.index) || action.index < 0) return current;
      const committed =
        action.committed || (current?.chart === action.chart && current.index === action.index && current.committed);
      if (current?.chart === action.chart && current.index === action.index && current.committed === committed) return current;
      return { chart: action.chart, index: action.index, committed };
    }
    default:
      return current;
  }
}

/** True when a committed selection moved to a different bucket. Hover updates do not tick. */
export function shouldSelectionHaptic(previous: ReviewChartSelection | null, next: ReviewChartSelection | null): boolean {
  if (!next?.committed) return false;
  if (previous?.chart === next.chart && previous.index === next.index) return false;
  return true;
}

/**
 * expo-haptics is not installed. A selection tick is only available when that package is present,
 * and only on iOS or Android. Web stays quiet either way.
 */
export function shouldPlaySelectionHaptic(platform: string, hapticsInstalled = false): boolean {
  if (!hapticsInstalled) return false;
  return platform === "ios" || platform === "android";
}

/** Single day: "Nov 18, 2026". Same-year bucket: "Nov 15 - Nov 21, 2026". */
export function formatReviewSelectionDate(start: string, end: string): string {
  if (!isIsoDate(start)) return "";
  if (!isIsoDate(end) || start === end || end < start) return formatFullDate(start);
  if (start.slice(0, 4) === end.slice(0, 4)) return `${formatMonthDay(start)} - ${formatMonthDay(end)}, ${start.slice(0, 4)}`;
  return `${formatFullDate(start)} - ${formatFullDate(end)}`;
}

/**
 * Local day the Log tab opens. A day bucket is that day.
 * A week or month opens its first local day, which is the bucket's own start.
 */
export function reviewSelectionLogDate(start: string, end: string): string {
  if (!isIsoDate(start)) return "";
  if (isIsoDate(end) && end < start) return "";
  return start;
}

export function formatReviewSelectionLine(dateLabel: string, metricLabel: string): string {
  return `${dateLabel} · ${metricLabel} ›`;
}

export type ReviewMetricTone = "green" | "yellow" | "red" | "food" | "energy" | "weight" | "empty";

export interface ReviewSelectionCopy {
  dateLabel: string;
  metricLabel: string;
  tone: ReviewMetricTone;
  logDate: string;
  /** Single line. The metric is colored separately in the pill. */
  line: string;
}

export function reviewSelectionCopy(
  kind: ReviewChartKind,
  bucket: ReviewSelectionBucket,
  unit: UnitSystem,
): ReviewSelectionCopy {
  const dateLabel = formatReviewSelectionDate(bucket.start, bucket.end);
  const metricLabel = formatReviewSelectionMetric(kind, bucket, unit);
  return {
    dateLabel,
    metricLabel,
    tone: reviewSelectionTone(kind, bucket),
    logDate: reviewSelectionLogDate(bucket.start, bucket.end),
    line: formatReviewSelectionLine(dateLabel, metricLabel),
  };
}

/** Bucket values are the chart's per-day averages, so a week bar and its pill show the same number. */
export function formatReviewSelectionMetric(kind: ReviewChartKind, bucket: ReviewSelectionBucket, unit: UnitSystem): string {
  switch (kind) {
    case "balance":
      return `${formatSignedReviewKcal(finite(bucket.eatenKcal) - finite(bucket.expenditureKcal))} kcal`;
    case "food":
      return `${formatReviewKcal(finite(bucket.eatenKcal))} kcal`;
    case "energy":
      return `${formatReviewKcal(finite(bucket.expenditureKcal))} kcal`;
    case "weight":
      return formatReviewSelectionWeight(bucket.weightKg, unit);
    default:
      return "";
  }
}

export function formatReviewSelectionWeight(kg: number | null, unit: UnitSystem): string {
  if (kg == null || !Number.isFinite(kg)) return "No entry";
  if (unit === "metric") return `${kg.toFixed(1)} kg`;
  return `${kgToLb(kg).toFixed(1)} lb`;
}

function reviewSelectionTone(kind: ReviewChartKind, bucket: ReviewSelectionBucket): ReviewMetricTone {
  if (kind === "balance") return bucket.tone;
  if (kind === "food") return "food";
  if (kind === "energy") return "energy";
  if (bucket.weightKg == null || !Number.isFinite(bucket.weightKg)) return "empty";
  return "weight";
}

function finite(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
