import { isIsoDate, macroTargetsForDay, remainingCalories, snapshotTarget, targetBurnOf, type DayPlanSnapshot, type MacroTargets } from "./caloriePlan";
import { balanceTone, type BalanceTone } from "./reviewCharts";

/**
 * Today's Lock Screen payload. Numbers match the Log screen's allowance
 * (`remainingCalories`) and the Review chart bands (`balanceTone`):
 * under or at the day's allowance, up to 250 kcal over, then further over.
 * `dateISO` is a local calendar date supplied by the caller.
 */
export interface LockScreenSummaryState {
  dateISO: string;
  /** Negative when eaten is past the day's allowance. */
  caloriesRemaining: number;
  /** 0–100, or higher when eaten passes the allowance. The ring arc caps at a full circle. */
  percentUsed: number;
  status: "on_target" | "off" | "way_off";
  eatenKcal: number;
  burnedKcal: number;
  proteinG: number;
  proteinGoalG: number;
  carbsG: number;
  carbsGoalG: number;
  fatG: number;
  fatGoalG: number;
}

export interface LockScreenSummaryInput {
  dateISO: string;
  snapshot: DayPlanSnapshot;
  eatenKcal: number;
  burnedKcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  baseMacros: MacroTargets;
  scaleMacrosWithPlan: boolean;
}

const ADHERENCE: Record<BalanceTone, LockScreenSummaryState["status"]> = {
  green: "on_target",
  yellow: "off",
  red: "way_off",
};

export function lockScreenAdherence(caloriesRemaining: number): LockScreenSummaryState["status"] {
  return ADHERENCE[balanceTone(-caloriesRemaining || 0)];
}

/**
 * Same denominator as the Log ring: eaten / (consumption allowance + burn beyond the planned burn).
 * Fast days use the fast allowance, because the Log ring stays empty on those days and this strip still needs a percent.
 * Values above 100 are kept so the label can show how far past the allowance the day is.
 */
export function lockScreenPercentUsed(snapshot: DayPlanSnapshot, eatenKcal: number, burnedKcal: number): number {
  const eaten = Math.max(0, eatenKcal);
  const burned = Number.isFinite(burnedKcal) ? burnedKcal : 0;
  if (snapshot.day.type === "fast") {
    const allowance = snapshot.fastAllowanceKcal;
    if (allowance <= 0) return eaten > 0 ? 100 : 0;
    return Math.max(0, Math.round((eaten / allowance) * 100));
  }
  const denominator = snapshotTarget(snapshot) - targetBurnOf(snapshot.day) + burned;
  if (denominator <= 0) return eaten > 0 ? 100 : 0;
  return Math.max(0, Math.round((eaten / denominator) * 100));
}

/** Width of a macro bar, capped at a full bar. A missing allowance stays empty. */
export function macroBarRatio(amountG: number, allowanceG: number): number {
  if (!(allowanceG > 0) || !Number.isFinite(amountG)) return 0;
  return Math.min(1, Math.max(0, amountG / allowanceG));
}

export function formatGroupedNumber(value: number): string {
  const rounded = Math.round(value);
  const sign = rounded < 0 ? "-" : "";
  const digits = String(Math.abs(rounded));
  return sign + digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export function lockScreenHeadline(state: Pick<LockScreenSummaryState, "caloriesRemaining">): {
  amount: string;
  suffix: string;
  over: boolean;
} {
  const over = state.caloriesRemaining < 0;
  return {
    amount: formatGroupedNumber(Math.abs(state.caloriesRemaining)),
    suffix: over ? "kcal over" : "kcal left",
    over,
  };
}

export function lockScreenHeadlineText(state: Pick<LockScreenSummaryState, "caloriesRemaining">): string {
  const headline = lockScreenHeadline(state);
  return `${headline.amount} ${headline.suffix}`;
}

export function lockScreenDetail(state: Pick<LockScreenSummaryState, "eatenKcal" | "burnedKcal">): string {
  const burned = Math.round(state.burnedKcal);
  const burnedText = `${burned < 0 ? "" : "+"}${formatGroupedNumber(burned)}`;
  return `${formatGroupedNumber(state.eatenKcal)} eaten · ${burnedText} burned`;
}

export function lockScreenCompactTrailing(state: Pick<LockScreenSummaryState, "caloriesRemaining">): string {
  const over = state.caloriesRemaining < 0;
  const amount = formatGroupedNumber(Math.abs(state.caloriesRemaining));
  return over ? `${amount} over` : `${amount} left`;
}

function whole(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value);
}

export function buildLockScreenSummary(input: LockScreenSummaryInput): LockScreenSummaryState {
  if (!isIsoDate(input.dateISO)) throw new Error(`Invalid date: ${input.dateISO}`);
  const eaten = whole(input.eatenKcal);
  const burned = Math.max(0, whole(input.burnedKcal));
  const remaining = remainingCalories(input.snapshot, eaten, burned);
  const macros = macroTargetsForDay(input.baseMacros, input.snapshot, input.scaleMacrosWithPlan);
  return {
    dateISO: input.dateISO,
    caloriesRemaining: remaining,
    percentUsed: lockScreenPercentUsed(input.snapshot, eaten, burned),
    status: lockScreenAdherence(remaining),
    eatenKcal: eaten,
    burnedKcal: burned,
    proteinG: Math.max(0, whole(input.proteinG)),
    proteinGoalG: macros ? whole(macros.proteinG) : 0,
    carbsG: Math.max(0, whole(input.carbsG)),
    carbsGoalG: macros ? whole(macros.carbsG) : 0,
    fatG: Math.max(0, whole(input.fatG)),
    fatGoalG: macros ? whole(macros.fatG) : 0,
  };
}
