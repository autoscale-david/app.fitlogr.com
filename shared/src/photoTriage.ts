export interface TriageLabel {
  id: string;
  confidence: number;
}

export type TriageVerdict = "food" | "workout" | "uncertain" | "not_relevant";

export interface PhotoTriagePolicy {
  version: string;
  foodLabels: readonly string[];
  workoutLabels: readonly string[];
  foodKeywords: readonly string[];
  workoutKeywords: readonly string[];
  /** Takeout / container labels that warrant analysis when paired with a dining/table cue. */
  containerLabels: readonly string[];
  diningContextLabels: readonly string[];
  /** Packaged single items (a bar, carton, nutrition label) sent for analysis on their own. */
  packagedLabels: readonly string[];
  packagedKeywords: readonly string[];
  /** A food label at or above this is food. */
  foodThreshold: number;
  /** A workout label at or above this is a workout. */
  workoutThreshold: number;
  /** Threshold for paired container + dining context cues. */
  containerPairThreshold: number;
  /** A packaged-food label at or above this is sent for analysis without a table cue. */
  packagedThreshold: number;
  /** A weaker food or workout label is uncertain rather than discarded. */
  uncertainThreshold: number;
  /** If the strongest label is below this, the photo is uncertain. */
  lowConfidence: number;
  /** When true, uncertain photos are sent for analysis. One switch for a stricter filter. */
  sendUncertain: boolean;
}

export const PHOTO_TRIAGE_POLICY: PhotoTriagePolicy = {
  version: "2026-11-30",
  foodLabels: [
    "food",
    "meal",
    "dish",
    "fruit",
    "vegetable",
    "dessert",
    "beverage",
    "drink",
    "tableware",
    "utensil",
    "cup",
    "mug",
    "bowl",
    "plate",
    "platter",
    "glass",
    "bottle",
    "cutlery",
    "fork",
    "spoon",
    "chopsticks",
    "saucer",
    "drinkware",
    "glassware",
    "kitchenware",
    "tea",
    "coffee",
    "milk",
    "juice",
    "soup",
    "salad",
    "sandwich",
    "burger",
    "pizza",
    "pasta",
    "rice",
    "noodle",
    "chicken",
    "meat",
    "seafood",
    "sushi",
    "pastry",
    "bread",
    "snack",
    "breakfast",
    "lunch",
    "dinner",
  ],
  workoutLabels: ["exercise_machine", "treadmill", "dumbbell", "barbell", "gym", "stationary_bike", "elliptical"],
  foodKeywords: [
    "food",
    "meal",
    "dish",
    "fruit",
    "vegetable",
    "drink",
    "beverage",
    "dessert",
    "cuisine",
    "snack",
    "bread",
    "pizza",
    "salad",
    "pasta",
    "coffee",
    "tableware",
    "utensil",
    "cutlery",
    "chopstick",
    "teacup",
    "coffee_cup",
    "paper_cup",
    "cupcake",
    "mug",
    "bowl",
    "plate",
    "platter",
    "takeout",
    "lunchbox",
    "bento",
    "soup",
    "noodle",
    "sushi",
    "burger",
    "sandwich",
    "taco",
    "pastry",
    "chicken",
    "seafood",
    "dining",
    "wine_glass",
    "drinking_glass",
    "beer_glass",
    "cocktail",
    "smoothie",
    "milkshake",
    "boba",
  ],
  workoutKeywords: ["gym", "exercise", "treadmill", "dumbbell", "barbell", "workout", "elliptical", "stationary_bike", "display", "screen"],
  containerLabels: ["container", "carton", "box", "packaging", "tray", "wrapper"],
  diningContextLabels: ["table", "counter", "countertop", "dining", "restaurant", "cafe", "kitchen", "napkin", "tray"],
  packagedLabels: ["container", "carton", "box", "packaging", "wrapper", "label", "packaged goods", "packaged_goods"],
  packagedKeywords: ["packag", "wrapper", "barcode", "nutrition", "protein_bar", "snack_bar", "yogurt"],
  foodThreshold: 0.2,
  workoutThreshold: 0.3,
  containerPairThreshold: 0.25,
  packagedThreshold: 0.15,
  uncertainThreshold: 0.05,
  lowConfidence: 0.3,
  sendUncertain: true,
};

/** A people or adult label at or above this means the frame is a portrait, not a plate. */
export const PORTRAIT_DOMINANT_CONFIDENCE = 0.8;

const PORTRAIT_LABELS = new Set(["people", "adult", "person"]);

/**
 * Place settings and drinkware. They can send a photo on their own.
 * They do not count as food when the frame is a portrait of people.
 */
const TABLEWARE_LABELS = new Set([
  "tableware",
  "utensil",
  "cutlery",
  "chopstick",
  "chopsticks",
  "fork",
  "spoon",
  "knife",
  "teacup",
  "coffee_cup",
  "paper_cup",
  "cup",
  "mug",
  "bowl",
  "plate",
  "platter",
  "saucer",
  "glass",
  "wine_glass",
  "drinking_glass",
  "beer_glass",
  "glassware",
  "drinkware",
  "bottle",
  "kitchenware",
]);

/**
 * True when people dominate the frame and no real food noun clears the food threshold.
 * Tableware, utensils, and glasses do not count as that noun.
 */
export function peopleDominantWithoutFood(
  labels: readonly TriageLabel[] | null | undefined,
  policy: PhotoTriagePolicy = PHOTO_TRIAGE_POLICY,
): boolean {
  if (!labels || labels.length === 0) return false;
  const portrait = labels.some((label) => isPortraitLabel(label.id) && label.confidence >= PORTRAIT_DOMINANT_CONFIDENCE);
  if (!portrait) return false;
  return !labels.some((label) => label.confidence >= policy.foodThreshold && isFoodNoun(label.id, policy));
}

export function triage(labels: readonly TriageLabel[], policy: PhotoTriagePolicy = PHOTO_TRIAGE_POLICY): { verdict: TriageVerdict; matched: string[] } {
  const food = matching(labels, policy.foodLabels, policy.foodKeywords);
  const workout = matching(labels, policy.workoutLabels, policy.workoutKeywords, "token");
  const portraitBlocksFood = peopleDominantWithoutFood(labels, policy);
  const foodHit = portraitBlocksFood ? undefined : food.find((label) => label.confidence >= policy.foodThreshold);
  if (foodHit) return { verdict: "food", matched: [foodHit.id] };
  const workoutHit = workout.find((label) => label.confidence >= policy.workoutThreshold);
  if (workoutHit) return { verdict: "workout", matched: [workoutHit.id] };
  if (portraitBlocksFood) {
    const packagedHit = matching(labels, policy.packagedLabels, policy.packagedKeywords).find(
      (label) => label.confidence >= policy.packagedThreshold,
    );
    if (packagedHit) return { verdict: "uncertain", matched: [packagedHit.id] };
    const best = labels.reduce((max, label) => Math.max(max, label.confidence), 0);
    if (best >= policy.lowConfidence) return { verdict: "not_relevant", matched: [] };
    return { verdict: "uncertain", matched: [] };
  }
  const packagedHit = matching(labels, policy.packagedLabels, policy.packagedKeywords).find(
    (label) => label.confidence >= policy.packagedThreshold,
  );
  if (packagedHit) return { verdict: "uncertain", matched: [packagedHit.id] };
  const containerHit = matching(labels, policy.containerLabels, []).find((label) => label.confidence >= policy.containerPairThreshold);
  const diningHit = matching(labels, policy.diningContextLabels, []).find((label) => label.confidence >= policy.containerPairThreshold);
  if (containerHit && diningHit) {
    return { verdict: "uncertain", matched: [containerHit.id, diningHit.id] };
  }
  const weak = [...food, ...workout].find((label) => label.confidence >= policy.uncertainThreshold);
  const best = labels.reduce((max, label) => Math.max(max, label.confidence), 0);
  if (weak || labels.length === 0 || best < policy.lowConfidence) {
    return { verdict: "uncertain", matched: weak ? [weak.id] : [] };
  }
  return { verdict: "not_relevant", matched: [] };
}

export function sendsForAnalysis(verdict: TriageVerdict, policy: PhotoTriagePolicy = PHOTO_TRIAGE_POLICY): boolean {
  if (verdict === "food" || verdict === "workout") return true;
  return verdict === "uncertain" && policy.sendUncertain;
}

function isPortraitLabel(id: string): boolean {
  const normalized = id.toLowerCase();
  if (PORTRAIT_LABELS.has(normalized)) return true;
  return labelTokens(normalized).some((token) => PORTRAIT_LABELS.has(token));
}

function isTablewareLabel(id: string): boolean {
  const normalized = id.toLowerCase();
  if (TABLEWARE_LABELS.has(normalized)) return true;
  return labelTokens(normalized).some((token) => TABLEWARE_LABELS.has(token));
}

function isFoodNoun(id: string, policy: PhotoTriagePolicy): boolean {
  if (isTablewareLabel(id)) return false;
  return matching([{ id, confidence: 1 }], policy.foodLabels, policy.foodKeywords).length > 0;
}

function labelTokens(id: string): string[] {
  return id.toLowerCase().split(/[^a-z0-9]+/).filter((token) => token.length > 0);
}

function matching(
  labels: readonly TriageLabel[],
  exact: readonly string[],
  keywords: readonly string[],
  keywordMode: "substring" | "token" = "substring",
): TriageLabel[] {
  const exactSet = new Set(exact.map((item) => item.toLowerCase()));
  return labels.filter((label) => {
    const id = label.id.toLowerCase();
    if (exactSet.has(id)) return true;
    return keywords.some((word) => keywordHit(id, word, keywordMode));
  });
}

function keywordHit(id: string, word: string, mode: "substring" | "token"): boolean {
  if (mode === "substring") return id.includes(word);
  if (id === word) return true;
  return id.split(/[^a-z0-9]+/).includes(word);
}
