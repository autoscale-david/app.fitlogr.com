import { atwaterCalories, round1 } from "./nutrition";

/** A typical-product guess is not a label read, so it cannot be fully certain. */
export const TYPICAL_PROFILE_CONFIDENCE = 0.65;

const TYPICAL_PROFILE = /typical profile|typical product|typical bar/i;
const NET_CARB = /(\d+(?:\.\d+)?)\s*g(?:rams)?\s+net\s+carbs?|net\s+carbs?\s*(?:of|:)?\s*(\d+(?:\.\d+)?)\s*g/i;
const FIBER_OR_ALCOHOL = /fiber|sugar alcohol|net carb/i;

export function isTypicalProfile(text: string): boolean {
  return TYPICAL_PROFILE.test(text);
}

/** Grams of net carbohydrate mentioned in model notes, when a number is present. */
export function netCarbGrams(text: string): number | null {
  const match = text.match(NET_CARB);
  const raw = match?.[1] ?? match?.[2];
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Packaged bars often report total carbohydrate while the printed calories follow net carbs
 * (fiber and sugar alcohols). Prefer the stated net carbs. When the notes name fiber or
 * sugar alcohols and the 4/4/9 total is above the printed calories, subtract those grams,
 * or shrink carbs by the overshoot when the grams are not stated. A typical-profile guess
 * is capped below full confidence.
 */
export function reconcilePackagedVision(record: Record<string, unknown>): void {
  const notes = [record.notes, record.reason].filter((value): value is string => typeof value === "string").join(" ");
  if (!notes.trim()) return;
  const typical = isTypicalProfile(notes);
  if (typical && typeof record.confidence === "number") {
    record.confidence = Math.min(record.confidence, TYPICAL_PROFILE_CONFIDENCE);
  }
  if (!Array.isArray(record.items)) return;
  for (const item of record.items) {
    if (!item || typeof item !== "object") continue;
    reconcileItem(item as Record<string, unknown>, notes, typical);
  }
}

function reconcileItem(item: Record<string, unknown>, notes: string, typical: boolean): void {
  const net = netCarbGrams(`${notes} ${typeof item.name === "string" ? item.name : ""}`);
  if (net !== null && typeof item.carbs_g === "number" && item.carbs_g > net + 0.5) {
    item.carbs_g = round1(net);
  }
  if (FIBER_OR_ALCOHOL.test(notes)) shrinkCarbsToCalories(item, notes);
  if (typical && typeof item.confidence === "number") {
    item.confidence = Math.min(item.confidence, TYPICAL_PROFILE_CONFIDENCE);
  }
}

const FIBER_GRAMS =
  /(?:(\d+(?:\.\d+)?)\s*g(?:rams)?\s+(?:of\s+)?(?:dietary\s+)?fib(?:er|re))|(?:(?:dietary\s+)?fib(?:er|re)\s*(?:of|:)?\s*(\d+(?:\.\d+)?)\s*g)/i;
const SUGAR_ALCOHOL_GRAMS =
  /(?:(\d+(?:\.\d+)?)\s*g(?:rams)?\s+(?:of\s+)?sugar\s+alcohols?)|(?:sugar\s+alcohols?\s*(?:of|:)?\s*(\d+(?:\.\d+)?)\s*g)/i;

function shrinkCarbsToCalories(item: Record<string, unknown>, notes = ""): void {
  const calories = finite(item.calories_kcal);
  const protein = finite(item.protein_g);
  const carbs = finite(item.carbs_g);
  const fat = finite(item.fat_g);
  if (calories === null || protein === null || carbs === null || fat === null) return;
  const expected = atwaterCalories(protein, carbs, fat);
  if (expected <= calories) return;
  const fiber = labeledGrams(notes, FIBER_GRAMS);
  const alcohols = labeledGrams(notes, SUGAR_ALCOHOL_GRAMS);
  if (fiber !== null || alcohols !== null) {
    const offset = (fiber ?? 0) + (alcohols ?? 0);
    if (offset > 0) {
      item.carbs_g = round1(Math.max(0, carbs - offset));
      return;
    }
  }
  const excess = expected - calories;
  item.carbs_g = round1(Math.max(0, carbs - excess / 4));
}

function labeledGrams(text: string, pattern: RegExp): number | null {
  const match = text.match(pattern);
  const raw = match?.[1] ?? match?.[2];
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
