const STOP = new Set(["with", "and", "the", "for", "from", "style", "piece", "pieces", "serving", "cooked"]);
const SHORT_FOOD = new Set(["egg", "eggs", "rice", "tofu", "soup", "fries", "fry", "oil"]);

export interface LoggedFoodMeal {
  id: string;
  itemNames: readonly string[];
}

export interface ForeignFoodGuard {
  /** Parallel to the incoming names. False means the line belongs to another logged meal. */
  keep: boolean[];
  /** Set when every incoming line belongs to one other meal. */
  attachMealId: string | null;
}

/**
 * Drops an incoming line only when it shares two or more significant tokens with a
 * different logged meal and fewer with the meal being updated. One shared token
 * (eggs vs crab-eggs) is not enough. Soup and fruit that share nothing stay.
 */
export function foodsFromOtherMeals(
  incomingNames: readonly string[],
  candidateNames: readonly string[],
  others: readonly LoggedFoodMeal[],
): ForeignFoodGuard {
  const keep = incomingNames.map(() => true);
  const droppedByMeal = new Map<string, number>();
  for (let index = 0; index < incomingNames.length; index += 1) {
    const tokens = significantFoodTokens(incomingNames[index] ?? "");
    const candidateHits = tokenHits(tokens, candidateNames);
    let bestForeign = 0;
    let bestId: string | null = null;
    for (const meal of others) {
      const hits = tokenHits(tokens, meal.itemNames);
      if (hits > bestForeign || (hits === bestForeign && hits > 0 && bestId !== null && meal.id < bestId)) {
        bestForeign = hits;
        bestId = meal.id;
      }
    }
    if (bestForeign >= 2 && bestForeign > candidateHits && bestId) {
      keep[index] = false;
      droppedByMeal.set(bestId, (droppedByMeal.get(bestId) ?? 0) + 1);
    }
  }
  const dropped = keep.filter((flag) => !flag).length;
  let attachMealId: string | null = null;
  if (incomingNames.length > 0 && dropped === incomingNames.length) {
    const ranked = [...droppedByMeal.entries()].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]));
    attachMealId = ranked[0]?.[0] ?? null;
  }
  return { keep, attachMealId };
}

export function significantFoodTokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((token) => token.length > 0 && !STOP.has(token) && (token.length >= 4 || SHORT_FOOD.has(token)))
    .map(stemFood);
}

function tokenHits(tokens: readonly string[], names: readonly string[]): number {
  const hay = new Set(names.flatMap(significantFoodTokens));
  const seen = new Set<string>();
  let count = 0;
  for (const token of tokens) {
    const key = stemFood(token);
    if (seen.has(key) || !hay.has(key)) continue;
    seen.add(key);
    count += 1;
  }
  return count;
}

function stemFood(token: string): string {
  if (token.length > 3 && token.endsWith("s") && !token.endsWith("ss")) return token.slice(0, -1);
  return token;
}
