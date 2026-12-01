import { round1 } from "./nutrition";

export type ClientMealWrite = "create" | "edit" | "preserve";

export interface MealContentItem {
  id?: string | null;
  name: string;
  quantity?: number | null;
  calories_kcal: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
}

export interface MealContent {
  name: string;
  eatenAt?: string | null;
  items: readonly MealContentItem[];
}

export interface MealWriteSnapshot extends MealContent {
  updatedAt: string;
}

export interface IncomingMealWrite extends MealContent {
  userEdited?: boolean;
  baseUpdatedAt?: string | null;
}

/**
 * A client save must not freeze an AI meal.
 * Unchanged food is preserved even when the phone sends `user_edited`.
 * A real change with the current item ids, or an explicit edit, is applied.
 * A stale item-id set (an older AI pass) is preserved so a newer estimate stays.
 */
export function decideClientMealWrite(existing: MealWriteSnapshot | null, incoming: IncomingMealWrite): ClientMealWrite {
  if (!existing) return "create";
  if (mealContentMatches(existing, incoming)) return "preserve";
  if (incoming.userEdited === true) return "edit";
  if (staleForeignIds(existing.items, incoming.items)) return "preserve";
  return "edit";
}

export function mealContentMatches(left: MealContent, right: MealContent): boolean {
  if (left.name.trim() !== right.name.trim()) return false;
  if (left.eatenAt && right.eatenAt && left.eatenAt !== right.eatenAt) return false;
  const a = left.items.map(itemKey).sort();
  const b = right.items.map(itemKey).sort();
  if (a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
}

export function mealFormSnapshot(
  name: string,
  items: readonly {
    id: string;
    name: string;
    quantity: number;
    caloriesKcal: number;
    proteinG: number;
    carbsG: number;
    fatG: number;
  }[],
): string {
  return JSON.stringify({
    name: name.trim(),
    foods: items.map((item) => ({
      id: item.id,
      name: item.name.trim(),
      quantity: round1(item.quantity),
      caloriesKcal: round1(item.caloriesKcal),
      proteinG: round1(item.proteinG),
      carbsG: round1(item.carbsG),
      fatG: round1(item.fatG),
    })),
  });
}

/** Every incoming id is present, and none of them belong to the meal that is on the server now. */
function staleForeignIds(existing: readonly MealContentItem[], incoming: readonly MealContentItem[]): boolean {
  const current = idsOf(existing);
  const next = idsOf(incoming);
  if (!current || !next || current.length === 0 || next.length === 0) return false;
  const currentSet = new Set(current);
  return next.every((id) => !currentSet.has(id));
}

function idsOf(items: readonly MealContentItem[]): string[] | null {
  const ids: string[] = [];
  for (const item of items) {
    if (!item.id) return null;
    ids.push(item.id);
  }
  return ids;
}

function itemKey(item: MealContentItem): string {
  return [
    item.name.trim().toLowerCase(),
    round1(item.quantity ?? 1),
    round1(item.calories_kcal),
    round1(item.protein_g),
    round1(item.carbs_g),
    round1(item.fat_g),
  ].join("|");
}
