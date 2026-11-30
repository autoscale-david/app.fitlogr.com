import { round1, sumMacros } from "./nutrition";

/**
 * Calorie multiplier for the meal editor.
 * The track is linear in position and piecewise in multiplier, centered on 1.0x:
 * 0% = 0.5x, 25% = 0.75x, 50% = 1.0x, 75% = 1.5x, 100% = 2.0x.
 */
export const CALORIE_MULTIPLIER_MIN = 0.5;
export const CALORIE_MULTIPLIER_MAX = 2;
/** Position distance around the center tick that snaps back to exactly 1.0x. */
export const MULTIPLIER_SNAP_DISTANCE = 0.03;
/** Nearest-step for calories while the multiplier is away from 1.0x. */
export const KCAL_STEP = 5;
/** Below this, 0.5x–2.0x cannot move in 5 kcal steps, so the slider uses a fallback base. */
export const MIN_SLIDER_BASE_KCAL = 10;
/** 0.5x–2.0x of a zero or tiny item becomes 20–80 kcal. */
export const FALLBACK_SLIDER_BASE_KCAL = 40;
export const MAX_ITEM_KCAL = 20000;
export const MAX_MACRO_G = 2000;

const PROTEIN_KCAL_PER_G = 4;
const CARB_KCAL_PER_G = 4;
const FAT_KCAL_PER_G = 9;

export const CALORIE_MULTIPLIER_TICKS = [
  { multiplier: 0.5, position: 0 },
  { multiplier: 0.75, position: 0.25 },
  { multiplier: 1, position: 0.5 },
  { multiplier: 1.5, position: 0.75 },
  { multiplier: 2, position: 1 },
] as const;

export interface MacroFractions {
  protein: number;
  carbs: number;
  fat: number;
}

export interface MacroAmounts {
  caloriesKcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
}

export interface MacroSplit {
  caloriesKcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  fractions: MacroFractions;
  left: number;
  right: number;
}

function finiteNonNegative(value: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return value;
}

function finiteMacro(value: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return 0;
  return value;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function clamp01(value: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return clamp(value, 0, 1);
}

/** Map a 0–1 track position to the piecewise multiplier. */
export function positionToMultiplier(position: number): number {
  const t = clamp01(position);
  return t <= 0.5 ? CALORIE_MULTIPLIER_MIN + t : CALORIE_MULTIPLIER_MAX * t;
}

/** Map a multiplier back onto the track. Values outside 0.5x–2.0x clamp to the ends. */
export function multiplierToPosition(multiplier: number): number {
  const m = clamp(finiteNonNegative(multiplier) || CALORIE_MULTIPLIER_MIN, CALORIE_MULTIPLIER_MIN, CALORIE_MULTIPLIER_MAX);
  return m <= 1 ? m - CALORIE_MULTIPLIER_MIN : m / CALORIE_MULTIPLIER_MAX;
}

export function snapMultiplier(multiplier: number): number {
  const clamped = clamp(
    typeof multiplier === "number" && Number.isFinite(multiplier) ? multiplier : 1,
    CALORIE_MULTIPLIER_MIN,
    CALORIE_MULTIPLIER_MAX,
  );
  if (Math.abs(multiplierToPosition(clamped) - 0.5) <= MULTIPLIER_SNAP_DISTANCE + 1e-6) return 1;
  return clamped;
}

/**
 * Calories the 1.0x tick represents. A zero or tiny stored value cannot be scaled
 * (n × 0 stays 0), so the slider uses a fallback range instead of sticking at 0.
 */
export function sliderBaselineKcal(storedKcal: number): number {
  const kcal = finiteNonNegative(storedKcal);
  if (kcal < MIN_SLIDER_BASE_KCAL) return FALLBACK_SLIDER_BASE_KCAL;
  return Math.min(Math.round(kcal), MAX_ITEM_KCAL);
}

export function multiplierTickLabel(multiplier: number, baselineKcal: number): string {
  const text = `${multiplier.toFixed(2).replace(/0$/, "")}x`;
  if (multiplier !== 1) return text;
  return `${text} (${sliderBaselineKcal(baselineKcal)})`;
}

/** Calories at a multiplier of the stored baseline. Exactly 1.0x keeps the slider baseline, not a 5 kcal step. */
export function caloriesForMultiplier(storedBaselineKcal: number, multiplier: number): number {
  const baseline = sliderBaselineKcal(storedBaselineKcal);
  const m = clamp(
    typeof multiplier === "number" && Number.isFinite(multiplier) ? multiplier : 1,
    CALORIE_MULTIPLIER_MIN,
    CALORIE_MULTIPLIER_MAX,
  );
  if (m === 1) return baseline;
  const stepped = Math.round((baseline * m) / KCAL_STEP) * KCAL_STEP;
  return clamp(stepped, 0, MAX_ITEM_KCAL);
}

/** Thumb position for the calories currently shown. Exact baseline sits on the center tick. */
export function multiplierForCalories(storedBaselineKcal: number, caloriesKcal: number): number {
  const baseline = sliderBaselineKcal(storedBaselineKcal);
  const current = finiteNonNegative(caloriesKcal);
  if (baseline <= 0) return 1;
  if (Math.round(current) === baseline) return 1;
  if (finiteNonNegative(storedBaselineKcal) >= MIN_SLIDER_BASE_KCAL && Math.round(current) === Math.round(storedBaselineKcal)) return 1;
  return clamp(current / baseline, CALORIE_MULTIPLIER_MIN, CALORIE_MULTIPLIER_MAX);
}

export function normalizeFractions(fractions: MacroFractions): MacroFractions {
  const protein = finiteNonNegative(fractions?.protein);
  const carbs = finiteNonNegative(fractions?.carbs);
  const fat = finiteNonNegative(fractions?.fat);
  const total = protein + carbs + fat;
  if (total <= 0) return { protein: 1 / 3, carbs: 1 / 3, fat: 1 / 3 };
  return { protein: protein / total, carbs: carbs / total, fat: fat / total };
}

/** Energy share of the current grams. All-zero grams get an even split so the thumbs can still move. */
export function fractionsFromGrams(proteinG: number, carbsG: number, fatG: number): MacroFractions {
  return normalizeFractions({
    protein: finiteMacro(proteinG) * PROTEIN_KCAL_PER_G,
    carbs: finiteMacro(carbsG) * CARB_KCAL_PER_G,
    fat: finiteMacro(fatG) * FAT_KCAL_PER_G,
  });
}

/**
 * Integer percents that always sum to 100. Remainder goes to the largest fractional part.
 */
export function macroPercents(fractions: MacroFractions): { protein: number; carbs: number; fat: number } {
  const split = normalizeFractions(fractions);
  const exact = [split.protein * 100, split.carbs * 100, split.fat * 100];
  const floors = exact.map((value) => Math.floor(value + 1e-9));
  let remainder = 100 - floors.reduce((sum, value) => sum + value, 0);
  const order = exact
    .map((value, index) => ({ index, frac: value - Math.floor(value + 1e-9) }))
    .sort((a, b) => b.frac - a.frac || a.index - b.index);
  for (const entry of order) {
    if (remainder <= 0) break;
    floors[entry.index] += 1;
    remainder -= 1;
  }
  return { protein: floors[0] ?? 0, carbs: floors[1] ?? 0, fat: floors[2] ?? 0 };
}

/** protein_g = round((kcal * p) / 4), carbs the same, fat_g = round((kcal * f) / 9). */
export function gramsFromLockedCalories(kcal: number, fractions: MacroFractions): Pick<MacroAmounts, "proteinG" | "carbsG" | "fatG"> {
  const calories = clamp(finiteNonNegative(kcal), 0, MAX_ITEM_KCAL);
  const split = normalizeFractions(fractions);
  return {
    proteinG: clamp(Math.round((calories * split.protein) / PROTEIN_KCAL_PER_G), 0, MAX_MACRO_G),
    carbsG: clamp(Math.round((calories * split.carbs) / CARB_KCAL_PER_G), 0, MAX_MACRO_G),
    fatG: clamp(Math.round((calories * split.fat) / FAT_KCAL_PER_G), 0, MAX_MACRO_G),
  };
}

export function thumbsFromFractions(fractions: MacroFractions): { left: number; right: number } {
  const split = normalizeFractions(fractions);
  const left = clamp01(split.protein);
  const right = clamp01(split.protein + split.carbs);
  return left <= right ? { left, right } : { left: right, right: left };
}

export function fractionsFromThumbs(left: number, right: number): MacroFractions {
  const ordered = orderThumbs(left, right);
  return normalizeFractions({
    protein: ordered.left,
    carbs: ordered.right - ordered.left,
    fat: 1 - ordered.right,
  });
}

export function orderThumbs(left: number, right: number): { left: number; right: number } {
  const a = clamp01(left);
  const b = clamp01(right);
  return a <= b ? { left: a, right: b } : { left: b, right: a };
}

/** Drag one boundary. The other thumb stays put, and the two never cross. */
export function moveMacroThumb(
  left: number,
  right: number,
  thumb: "protein" | "fat",
  next: number,
): { left: number; right: number } {
  const current = orderThumbs(left, right);
  const x = clamp01(next);
  if (thumb === "protein") return { left: Math.min(x, current.right), right: current.right };
  return { left: current.left, right: Math.max(x, current.left) };
}

export function scaleItemCalories(baselineKcal: number, multiplier: number, fractions: MacroFractions): MacroAmounts & { multiplier: number } {
  const snapped = snapMultiplier(multiplier);
  const caloriesKcal = caloriesForMultiplier(baselineKcal, snapped);
  return { caloriesKcal, ...gramsFromLockedCalories(caloriesKcal, fractions), multiplier: snapped };
}

/**
 * Apply the calorie multiplier while the macro split stays locked.
 * Landing on 1.0x restores the stored calories (and the stored grams until the split itself changes).
 * A zero or tiny baseline uses the fallback range so the result can leave 0.
 */
export function applyCalorieMultiplier(
  baseline: MacroAmounts,
  multiplier: number,
  fractions: MacroFractions,
  splitEdited: boolean,
): MacroAmounts {
  const snapped = snapMultiplier(multiplier);
  const stored = finiteNonNegative(baseline.caloriesKcal);
  const usable = stored >= MIN_SLIDER_BASE_KCAL;
  if (snapped === 1 && usable && !splitEdited) {
    return {
      caloriesKcal: stored,
      proteinG: finiteMacro(baseline.proteinG),
      carbsG: finiteMacro(baseline.carbsG),
      fatG: finiteMacro(baseline.fatG),
    };
  }
  if (snapped === 1 && usable) {
    return { caloriesKcal: stored, ...gramsFromLockedCalories(stored, fractions) };
  }
  const scaled = scaleItemCalories(stored, snapped, fractions);
  return { caloriesKcal: scaled.caloriesKcal, proteinG: scaled.proteinG, carbsG: scaled.carbsG, fatG: scaled.fatG };
}

/** Move the split thumbs. Total calories stay locked and grams are recalculated. */
export function applyMacroSplit(caloriesKcal: number, left: number, right: number): MacroSplit {
  const thumbs = orderThumbs(left, right);
  const fractions = fractionsFromThumbs(thumbs.left, thumbs.right);
  const calories = clamp(finiteNonNegative(caloriesKcal), 0, MAX_ITEM_KCAL);
  return {
    caloriesKcal: calories,
    ...gramsFromLockedCalories(calories, fractions),
    fractions,
    left: thumbs.left,
    right: thumbs.right,
  };
}

export function rollupMealTotals(items: readonly MacroAmounts[]): MacroAmounts {
  const totals = sumMacros(
    items.map((item) => ({
      calories_kcal: finiteMacro(item.caloriesKcal),
      protein_g: finiteMacro(item.proteinG),
      carbs_g: finiteMacro(item.carbsG),
      fat_g: finiteMacro(item.fatG),
    })),
  );
  return {
    caloriesKcal: totals.calories_kcal,
    proteinG: totals.protein_g,
    carbsG: totals.carbs_g,
    fatG: totals.fat_g,
  };
}

export function scaledQuantity(baseQuantity: number, baselineKcal: number, caloriesKcal: number): number {
  const base = finiteNonNegative(baseQuantity) || 1;
  const stored = finiteNonNegative(baselineKcal);
  if (stored < MIN_SLIDER_BASE_KCAL) return clamp(Math.round(base * 100) / 100, 0.01, 1000);
  const scaled = Math.round(base * (finiteNonNegative(caloriesKcal) / stored) * 100) / 100;
  return clamp(scaled, 0.01, 1000);
}

function roundedKcal(value: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value);
}

function roundedGrams(value: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value * 10) / 10;
}

/** True when the editor would show the same kcal and grams. Display rounding is not a change. */
export function displayedMacrosMatch(current: MacroAmounts, baseline: MacroAmounts): boolean {
  return (
    roundedKcal(current.caloriesKcal) === roundedKcal(baseline.caloriesKcal) &&
    roundedGrams(current.proteinG) === roundedGrams(baseline.proteinG) &&
    roundedGrams(current.carbsG) === roundedGrams(baseline.carbsG) &&
    roundedGrams(current.fatG) === roundedGrams(baseline.fatG)
  );
}

/** Edited only after the name or the displayed macros actually diverge from the loaded item. */
export function foodItemEdited(name: string, originalName: string, current: MacroAmounts, baseline: MacroAmounts): boolean {
  if (name.trim() !== originalName.trim()) return true;
  return !displayedMacrosMatch(current, baseline);
}

/** Keep a typed name. An empty entry leaves the previous non-empty name in place. */
export function commitFoodName(existing: string, entered: string): string {
  const next = entered.trim().slice(0, 120);
  if (next) return next;
  return existing.trim().slice(0, 120);
}

/**
 * Type an exact calorie count. Grams follow the locked split.
 * 0 kcal clears the grams. A value outside 0.5x–2.0x is kept as typed;
 * the slider thumb clamps separately via `multiplierForCalories`.
 */
export function applyExactCalories(
  baseline: MacroAmounts,
  current: MacroAmounts,
  enteredKcal: number,
  fractions: MacroFractions,
  splitEdited: boolean,
): MacroAmounts {
  const calories = clamp(roundedKcal(enteredKcal), 0, MAX_ITEM_KCAL);
  if (calories === roundedKcal(current.caloriesKcal)) {
    return {
      caloriesKcal: finiteMacro(current.caloriesKcal),
      proteinG: finiteMacro(current.proteinG),
      carbsG: finiteMacro(current.carbsG),
      fatG: finiteMacro(current.fatG),
    };
  }
  if (calories === 0) return { caloriesKcal: 0, proteinG: 0, carbsG: 0, fatG: 0 };
  if (!splitEdited && calories === roundedKcal(baseline.caloriesKcal)) {
    return {
      caloriesKcal: finiteNonNegative(baseline.caloriesKcal),
      proteinG: finiteMacro(baseline.proteinG),
      carbsG: finiteMacro(baseline.carbsG),
      fatG: finiteMacro(baseline.fatG),
    };
  }
  return { caloriesKcal: calories, ...gramsFromLockedCalories(calories, fractions) };
}

export function scaledGrams(baseGrams: number | null, baselineKcal: number, caloriesKcal: number): number | null {
  if (baseGrams == null || !Number.isFinite(baseGrams) || baseGrams <= 0) return null;
  const stored = finiteNonNegative(baselineKcal);
  if (stored < MIN_SLIDER_BASE_KCAL) return Math.min(round1(baseGrams), 5000);
  const scaled = round1(baseGrams * (finiteNonNegative(caloriesKcal) / stored));
  if (scaled <= 0) return null;
  return Math.min(scaled, 5000);
}
