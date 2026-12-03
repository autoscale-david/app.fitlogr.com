import {
  WEEKDAY_LETTERS,
  addCalendarDays,
  calendarDaysBetween,
  effectiveSnapshot,
  formatFullDate,
  formatMonthDay,
  isIsoDate,
  remainingCalories,
  snapshotTarget,
  weekdayOf,
  type CaloriePlanSettings,
  type DayPlanSnapshot,
  type Weekday,
} from "./caloriePlan";

/**
 * Review-tab ranges, bucketing, and chart math.
 *
 * Local calendar dates only: every step uses Y-M-D day numbers from the calorie plan,
 * never UTC instants. Color compares the day's net to the Calorie Plan:
 * net = eaten - (maintenance baseline + active burn), target net is the plan offset.
 * That is the same over/under number as eaten versus the burn-adjusted consumption target.
 * Fast days ignore burn and compare eaten with the fast allowance (including 0 kcal).
 * The white target line is the plan consumption target (maintenance + offset + planned burn),
 * so it stays on the plan even when actual burn differs from the planned burn.
 */

export const REVIEW_SPANS = ["7d", "30d", "3m", "12m"] as const;
export type ReviewSpan = (typeof REVIEW_SPANS)[number];

/** +1 through +250 kcal over the day's target is the yellow band. Above that is red. */
export const BALANCE_YELLOW_MAX_KCAL = 250;

export const REVIEW_LB_PER_KG = 2.2046226218;

const MONTH_INITIALS = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"] as const;
const WEEK_INDEX: Record<Weekday, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

export interface ReviewWindow {
  span: ReviewSpan;
  /** Inclusive local calendar date. */
  start: string;
  /** Inclusive local calendar date. */
  end: string;
}

export function addCalendarMonths(date: string, months: number): string {
  if (!isIsoDate(date)) throw new Error(`Invalid date: ${date}`);
  const year = Number(date.slice(0, 4));
  const monthIndex = Number(date.slice(5, 7)) - 1 + months;
  const day = Number(date.slice(8, 10));
  const nextYear = year + Math.floor(monthIndex / 12);
  const nextMonth = ((monthIndex % 12) + 12) % 12;
  const clamped = Math.min(day, daysInMonth(nextYear, nextMonth));
  return `${nextYear}-${String(nextMonth + 1).padStart(2, "0")}-${String(clamped).padStart(2, "0")}`;
}

function daysInMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

/** Inclusive dates from `start` through `end`. Empty when the range is backwards or invalid. */
export function eachCalendarDate(start: string, end: string): string[] {
  if (!isIsoDate(start) || !isIsoDate(end) || start > end) return [];
  const dates: string[] = [];
  for (let date = start; date <= end; date = addCalendarDays(date, 1)) dates.push(date);
  return dates;
}

export function reviewWindow(span: ReviewSpan, end: string): ReviewWindow {
  if (!isIsoDate(end)) throw new Error(`Invalid date: ${end}`);
  const start =
    span === "7d"
      ? addCalendarDays(end, -6)
      : span === "30d"
        ? addCalendarDays(end, -29)
        : span === "3m"
          ? addCalendarDays(addCalendarMonths(end, -3), 1)
          : addCalendarDays(addCalendarMonths(end, -12), 1);
  return { span, start, end };
}

export function reviewRangeIncludesToday(window: ReviewWindow, today: string): boolean {
  return window.start <= today && today <= window.end;
}

/** Forward is off once the window already contains today, and when it already ends today or later. */
export function canStepReviewForward(window: ReviewWindow, today: string): boolean {
  return !reviewRangeIncludesToday(window, today) && window.end < today;
}

/**
 * Move by the current window's length. Forward that would pass today lands on the
 * window of the same span that ends today.
 */
export function stepReviewWindow(window: ReviewWindow, direction: -1 | 1, today: string): ReviewWindow {
  if (direction > 0 && !canStepReviewForward(window, today)) return window;
  const length = calendarDaysBetween(window.start, window.end) + 1;
  let end = addCalendarDays(window.end, direction * length);
  if (end > today) end = today;
  return reviewWindow(window.span, end);
}

export function formatReviewRange(window: ReviewWindow): string {
  return `${formatFullDate(window.start)} - ${formatFullDate(window.end)}`;
}

export type BalanceTone = "green" | "yellow" | "red";

export function balanceTone(overKcal: number): BalanceTone {
  const over = Math.round(overKcal);
  if (over <= 0) return "green";
  if (over <= BALANCE_YELLOW_MAX_KCAL) return "yellow";
  return "red";
}

export interface ReviewDaySource {
  date: string;
  today: string;
  eatenKcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  activeBurnKcal: number;
  weightKg: number | null;
  settings: CaloriePlanSettings;
  /** Frozen plan for a past day. Ignored for today and later. */
  storedSnapshot: DayPlanSnapshot | null;
}

export interface ReviewDay {
  date: string;
  eatenKcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  activeBurnKcal: number;
  /** Plan maintenance for the day. This is the resting baseline, not a second HealthKit resting total. */
  baselineKcal: number;
  expenditureKcal: number;
  /** eaten - baseline - active burn. Negative is under maintenance. */
  netKcal: number;
  /** Plan consumption target drawn as the stepped line. Fast days are the allowance. */
  consumptionTargetKcal: number;
  /** Eaten above the plan. Negative means under the target. Fast days ignore burn. */
  overKcal: number;
  tone: BalanceTone;
  fast: boolean;
  weightKg: number | null;
  /** Logged intake, active burn, or a fast day. Empty days are not treated as a deficit. */
  hasBalanceData: boolean;
  snapshot: DayPlanSnapshot;
}

export function buildReviewDay(source: ReviewDaySource): ReviewDay {
  const snapshot = effectiveSnapshot(source.settings, source.date, source.today, source.storedSnapshot);
  const eaten = Math.round(source.eatenKcal);
  const active = Math.round(Math.max(0, source.activeBurnKcal));
  const baseline = Math.round(snapshot.maintenanceCalories);
  const fast = snapshot.day.type === "fast";
  const over = -remainingCalories(snapshot, eaten, active) || 0;
  const weight = source.weightKg != null && Number.isFinite(source.weightKg) ? source.weightKg : null;
  return {
    date: source.date,
    eatenKcal: eaten,
    proteinG: Math.max(0, source.proteinG),
    carbsG: Math.max(0, source.carbsG),
    fatG: Math.max(0, source.fatG),
    activeBurnKcal: active,
    baselineKcal: baseline,
    expenditureKcal: baseline + active,
    netKcal: eaten - baseline - active,
    consumptionTargetKcal: snapshotTarget(snapshot),
    overKcal: over,
    tone: balanceTone(over),
    fast,
    weightKg: weight,
    hasBalanceData: eaten > 0 || active > 0 || fast,
    snapshot,
  };
}

export interface MacroSegments {
  proteinKcal: number;
  carbsKcal: number;
  fatKcal: number;
}

/** Macro calories scaled so the stack equals `eatenKcal`. Protein 4, carbs 4, fat 9. */
export function macroCalorieSegments(proteinG: number, carbsG: number, fatG: number, eatenKcal: number): MacroSegments {
  const protein = Math.max(0, proteinG) * 4;
  const carbs = Math.max(0, carbsG) * 4;
  const fat = Math.max(0, fatG) * 9;
  const sum = protein + carbs + fat;
  const eaten = Math.max(0, eatenKcal);
  if (sum <= 0 || eaten <= 0) return { proteinKcal: 0, carbsKcal: 0, fatKcal: 0 };
  const scale = eaten / sum;
  return { proteinKcal: protein * scale, carbsKcal: carbs * scale, fatKcal: fat * scale };
}

export interface BalanceSummary {
  avgNetKcal: number;
  avgOverKcal: number;
  tone: BalanceTone;
  onTarget: boolean;
}

/**
 * Average net over days with intake, burn, or a fast day.
 * An empty window is 0: unlogged days are not a measured deficit.
 */
export function balanceSummary(days: ReviewDay[]): BalanceSummary {
  const logged = days.filter((day) => day.hasBalanceData);
  if (logged.length === 0) return { avgNetKcal: 0, avgOverKcal: 0, tone: "green", onTarget: true };
  const avgNet = mean(logged.map((day) => day.netKcal));
  const avgOver = mean(logged.map((day) => day.overKcal));
  const tone = balanceTone(avgOver);
  return { avgNetKcal: avgNet, avgOverKcal: avgOver, tone, onTarget: tone === "green" };
}

export interface FoodSummary {
  avgKcal: number;
  avgProteinG: number;
  avgCarbsG: number;
}

/** Average intake over days that have food. An empty window averages to zero. */
export function foodSummary(days: ReviewDay[]): FoodSummary {
  const logged = days.filter((day) => day.eatenKcal > 0);
  if (logged.length === 0) return { avgKcal: 0, avgProteinG: 0, avgCarbsG: 0 };
  return {
    avgKcal: mean(logged.map((day) => day.eatenKcal)),
    avgProteinG: mean(logged.map((day) => day.proteinG)),
    avgCarbsG: mean(logged.map((day) => day.carbsG)),
  };
}

/** Intake strictly below this share of the day's baseline is left out of the macro average. */
const MACRO_AVERAGE_INTAKE_FRACTION = 0.5;

export interface FoodMacroAverages {
  /** Local days in the window whose intake reaches half of that day's baseline. */
  days: number;
  /** Null when no day qualifies, so the footer can show a dash instead of 0 or NaN. */
  avgProteinG: number | null;
  avgCarbsG: number | null;
  avgFatG: number | null;
}

/**
 * True when eaten calories are at least half of that day's Calorie Plan baseline.
 * The baseline is `baselineKcal`: rounded plan maintenance for the local day, the same
 * number the energy chart plots. A non-positive or non-finite baseline cannot define
 * that half, so the day does not count.
 */
export function countsForFoodMacroAverage(intakeKcal: number, baselineKcal: number): boolean {
  if (!Number.isFinite(intakeKcal) || !Number.isFinite(baselineKcal) || baselineKcal <= 0) return false;
  return !(intakeKcal < baselineKcal * MACRO_AVERAGE_INTAKE_FRACTION);
}

/**
 * Daily mean protein, carbs, and fat over the active Review window.
 * Days are the local Y-M-D rows, not chart buckets, so a week or month group cannot
 * hide an incomplete day. A day counts only when its intake reaches half of that day's
 * own baseline. Unlogged, 0 kcal, and partial days stay out. No qualifying day yields
 * null averages.
 */
export function foodMacroAverages(
  days: readonly Pick<ReviewDay, "date" | "eatenKcal" | "proteinG" | "carbsG" | "fatG" | "baselineKcal">[],
  window: Pick<ReviewWindow, "start" | "end">,
): FoodMacroAverages {
  const qualifying = days.filter(
    (day) => localDateInReviewWindow(day.date, window) && countsForFoodMacroAverage(day.eatenKcal, day.baselineKcal),
  );
  if (qualifying.length === 0) return { days: 0, avgProteinG: null, avgCarbsG: null, avgFatG: null };
  return {
    days: qualifying.length,
    avgProteinG: mean(qualifying.map((day) => macroGrams(day.proteinG))),
    avgCarbsG: mean(qualifying.map((day) => macroGrams(day.carbsG))),
    avgFatG: mean(qualifying.map((day) => macroGrams(day.fatG))),
  };
}

/** Whole grams, or an em dash when the window has no qualifying day. */
export function formatFoodMacroGrams(grams: number | null): string {
  if (grams == null || !Number.isFinite(grams)) return "—";
  return `${Math.round(Math.max(0, grams))}g`;
}

/** "Avg P 120g · C 180g · F 55g", matching the Food Consumption footer. */
export function formatFoodMacroLine(averages: FoodMacroAverages): string {
  return `Avg P ${formatFoodMacroGrams(averages.avgProteinG)} · C ${formatFoodMacroGrams(averages.avgCarbsG)} · F ${formatFoodMacroGrams(averages.avgFatG)}`;
}

function localDateInReviewWindow(date: string, window: Pick<ReviewWindow, "start" | "end">): boolean {
  if (!isIsoDate(date) || !isIsoDate(window.start) || !isIsoDate(window.end)) return false;
  return window.start <= date && date <= window.end;
}

function macroGrams(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, value);
}

export interface EnergySummary {
  avgKcal: number;
  /** Latest day's maintenance baseline. Steady windows use this for the reference line. */
  baselineKcal: number;
}

export function energySummary(days: ReviewDay[]): EnergySummary {
  if (days.length === 0) return { avgKcal: 0, baselineKcal: 0 };
  return {
    avgKcal: mean(days.map((day) => day.expenditureKcal)),
    baselineKcal: days[days.length - 1]?.baselineKcal ?? 0,
  };
}

export interface ReviewBucket {
  start: string;
  end: string;
  label: string;
  showLabel: boolean;
  eatenKcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  baselineKcal: number;
  activeBurnKcal: number;
  expenditureKcal: number;
  consumptionTargetKcal: number;
  tone: BalanceTone;
  /** Average of weigh-ins in the bucket, or null when the bucket has none. */
  weightKg: number | null;
  /** Compact active-burn label for the 7-day chart. Null on longer spans and when burn is 0. */
  activeLabel: string | null;
}

/**
 * 7d and 30d keep one bucket per day. 3m groups Sunday-start weeks. 12m groups calendar months.
 * Bar heights are the average day in the bucket, empty days included. Color uses days with data
 * so an unlogged day is not counted as a large deficit.
 */
export function buildReviewBuckets(days: ReviewDay[], span: ReviewSpan): ReviewBucket[] {
  const groups = groupDays(days, span);
  const labels = bucketLabels(span, groups.map((group) => ({ start: group[0]?.date ?? "", end: group[group.length - 1]?.date ?? "" })));
  return groups.map((group, index) => {
    const weighed = group.map((day) => day.weightKg).filter((value): value is number => value != null);
    const logged = group.filter((day) => day.hasBalanceData);
    const active = mean(group.map((day) => day.activeBurnKcal));
    const label = labels[index] ?? { label: "", showLabel: false };
    return {
      start: group[0]?.date ?? "",
      end: group[group.length - 1]?.date ?? "",
      label: label.label,
      showLabel: label.showLabel,
      eatenKcal: mean(group.map((day) => day.eatenKcal)),
      proteinG: mean(group.map((day) => day.proteinG)),
      carbsG: mean(group.map((day) => day.carbsG)),
      fatG: mean(group.map((day) => day.fatG)),
      baselineKcal: mean(group.map((day) => day.baselineKcal)),
      activeBurnKcal: active,
      expenditureKcal: mean(group.map((day) => day.expenditureKcal)),
      consumptionTargetKcal: mean(group.map((day) => day.consumptionTargetKcal)),
      tone: balanceTone(mean(logged.map((day) => day.overKcal))),
      weightKg: weighed.length > 0 ? mean(weighed) : null,
      activeLabel: span === "7d" && active >= 1 ? `+${formatReviewKcal(active)}` : null,
    };
  });
}

function groupDays(days: ReviewDay[], span: ReviewSpan): ReviewDay[][] {
  if (span === "7d" || span === "30d") return days.map((day) => [day]);
  const groups: ReviewDay[][] = [];
  for (const day of days) {
    const key = span === "3m" ? sundayWeekStart(day.date) : day.date.slice(0, 7);
    const current = groups[groups.length - 1];
    const currentKey = current?.[0] ? (span === "3m" ? sundayWeekStart(current[0].date) : current[0].date.slice(0, 7)) : null;
    if (!current || currentKey !== key) groups.push([day]);
    else current.push(day);
  }
  return groups;
}

function sundayWeekStart(date: string): string {
  return addCalendarDays(date, -WEEK_INDEX[weekdayOf(date)]);
}

function bucketLabels(span: ReviewSpan, buckets: { start: string; end: string }[]): { label: string; showLabel: boolean }[] {
  if (span === "7d") {
    return buckets.map((bucket) => ({ label: WEEKDAY_LETTERS[weekdayOf(bucket.start)], showLabel: true }));
  }
  if (span === "12m") {
    return buckets.map((bucket) => {
      const month = Number(bucket.start.slice(5, 7));
      return { label: MONTH_INITIALS[month - 1] ?? "", showLabel: true };
    });
  }
  if (span === "3m") {
    let lastMonth = "";
    return buckets.map((bucket) => {
      const month = bucket.start.slice(0, 7);
      const show = month !== lastMonth;
      lastMonth = month;
      return { label: show ? formatMonthDay(bucket.start) : "", showLabel: show };
    });
  }
  const show = new Set<number>([0]);
  for (let index = 7; index < buckets.length - 1; index += 7) show.add(index);
  if (buckets.length > 1) {
    const previous = [...show].filter((index) => index < buckets.length - 1).at(-1) ?? 0;
    if (buckets.length - 1 - previous >= 4) show.add(buckets.length - 1);
  }
  let lastShownMonth = "";
  return buckets.map((bucket, index) => {
    const month = bucket.start.slice(0, 7);
    const label = !lastShownMonth || month !== lastShownMonth ? formatMonthDay(bucket.start) : String(Number(bucket.start.slice(8, 10)));
    if (show.has(index)) lastShownMonth = month;
    return { label, showLabel: show.has(index) };
  });
}

export interface WeightSegment {
  fromIndex: number;
  toIndex: number;
  /** Dashed when one or more buckets between the points have no weigh-in. */
  dashed: boolean;
}

/** Solid between neighboring weigh-ins. Dashed across a gap. Points exist only where weight is present. */
export function weightSegments(weights: (number | null)[]): WeightSegment[] {
  const indexes = weights.flatMap((weight, index) => (weight == null ? [] : [index]));
  const segments: WeightSegment[] = [];
  for (let index = 1; index < indexes.length; index += 1) {
    const fromIndex = indexes[index - 1] ?? 0;
    const toIndex = indexes[index] ?? fromIndex;
    segments.push({ fromIndex, toIndex, dashed: toIndex - fromIndex > 1 });
  }
  return segments;
}

export function kgToLb(kg: number): number {
  return kg * REVIEW_LB_PER_KG;
}

export function formatReviewKcal(value: number): string {
  const rounded = Math.round(value);
  const sign = rounded < 0 ? "-" : "";
  const digits = String(Math.abs(rounded));
  return sign + digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export function formatSignedReviewKcal(value: number): string {
  const rounded = Math.round(value);
  if (rounded > 0) return `+${formatReviewKcal(rounded)}`;
  return formatReviewKcal(rounded);
}

export function formatBalanceStat(avgNetKcal: number): string {
  return `Avg ${formatSignedReviewKcal(avgNetKcal)} kcal/day`;
}

export function formatFoodStat(avgKcal: number): string {
  return `Avg ${formatReviewKcal(avgKcal)} kcal`;
}

export function formatEnergyStat(avgKcal: number): string {
  return `Avg ${formatReviewKcal(avgKcal)} kcal`;
}

/** First and last weigh-in in the window. One weigh-in has no arrow. None says so. */
export function formatWeightHeader(days: { weightKg: number | null }[]): string {
  const weighed = days.filter((day): day is { weightKg: number } => day.weightKg != null && Number.isFinite(day.weightKg));
  if (weighed.length === 0) return "No weigh-ins";
  const start = weighed[0]?.weightKg ?? 0;
  if (weighed.length === 1) return `${formatPounds(start)} lb`;
  const end = weighed[weighed.length - 1]?.weightKg ?? start;
  return `${formatPounds(start)} → ${formatPounds(end)} lb (${formatPoundDelta(start, end)})`;
}

function formatPounds(kg: number): string {
  return (kg * REVIEW_LB_PER_KG).toFixed(1);
}

function formatPoundDelta(startKg: number, endKg: number): string {
  const delta = Number(formatPounds(endKg)) - Number(formatPounds(startKg));
  const rounded = Number(delta.toFixed(1));
  return rounded > 0 ? `+${rounded.toFixed(1)}` : rounded.toFixed(1);
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
