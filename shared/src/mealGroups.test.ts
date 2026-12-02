import { describe, expect, it } from "vitest";
import { MealSchema } from "./schemas/meals";
import { hammingDistance, parseMealGroupVision, PHOTO_LIMITS } from "./photos";
import {
  SAME_MEAL_WINDOW_MS,
  chunkMealCluster,
  clusterMealPhotos,
  dedupeMealFrames,
  mealPhotoIds,
  mergedMealMessage,
  nearestLoggedMeal,
  type MealPhotoStamp,
} from "./mealGroups";

const HOUR = SAME_MEAL_WINDOW_MS;

function stamp(id: string, minutes: number, localDate = "2026-11-29", extra: Partial<MealPhotoStamp> = {}): MealPhotoStamp {
  return {
    id,
    capturedAtMs: Date.parse("2026-11-29T18:00:00.000Z") + minutes * 60 * 1000,
    localDate,
    ...extra,
  };
}

describe("same-meal time windows", () => {
  it("keeps photos within 60 minutes together and splits a longer gap", () => {
    expect(clusterMealPhotos([stamp("a", 0), stamp("b", 60)]).map((group) => group.map((photo) => photo.id))).toEqual([["a", "b"]]);
    expect(clusterMealPhotos([stamp("a", 0), stamp("b", 61)]).map((group) => group.map((photo) => photo.id))).toEqual([["a"], ["b"]]);
    const chainedGap = [stamp("a", 0), stamp("b", 59), stamp("c", 130)];
    expect(clusterMealPhotos(chainedGap).map((group) => group.map((photo) => photo.id))).toEqual([
      ["a", "b"],
      ["c"],
    ]);
  });

  it("chains timestamps when each step is within an hour even if the span is longer", () => {
    const photos = [stamp("early", 0), stamp("middle", 50), stamp("late", 100)];
    expect(clusterMealPhotos(photos).map((group) => group.map((photo) => photo.id))).toEqual([["early", "middle", "late"]]);
  });

  it("does not cross a local date boundary", () => {
    const evening = stamp("evening", 0, "2026-11-29");
    const nextMorning = { ...stamp("morning", 30), localDate: "2026-11-30" };
    expect(clusterMealPhotos([evening, nextMorning])).toHaveLength(2);
  });

  it("chunks a long chain so one estimate stays within the photo cap", () => {
    const photos = Array.from({ length: 7 }, (_, index) => stamp(`p${index}`, index * 10));
    expect(clusterMealPhotos(photos)).toHaveLength(1);
    expect(chunkMealCluster(photos, 6).map((group) => group.length)).toEqual([6, 1]);
  });
});

describe("exact frames before a group estimate", () => {
  it("drops identical files, near dHashes, and 2 second bursts, and keeps a different angle", () => {
    const eye = stamp("eye", 0, "2026-11-29", {
      assetId: "ph://eye",
      contentSha256: "a".repeat(64),
      perceptualHash: "0000000000000000",
    });
    const sameFile = stamp("copy", 5, "2026-11-29", {
      assetId: "ph://copy",
      contentSha256: "a".repeat(64),
      perceptualHash: "ffffffffffffffff",
    });
    const near = stamp("near", 8, "2026-11-29", {
      assetId: "ph://near",
      contentSha256: "b".repeat(64),
      perceptualHash: "0000000000000001",
    });
    const kiwi = stamp("kiwi", 0.02, "2026-11-29", {
      assetId: "ph://kiwi",
      contentSha256: "c".repeat(64),
      perceptualHash: "ffffffffffffffff",
    });
    const mailer = stamp("mailer", 0.01, "2026-11-29", {
      assetId: "ph://mailer",
      contentSha256: "e".repeat(64),
      perceptualHash: "00000000000003ff",
    });
    const overhead = stamp("overhead", 4, "2026-11-29", {
      assetId: "ph://overhead",
      contentSha256: "d".repeat(64),
      perceptualHash: "0f0f0f0f0f0f0f0f",
    });
    const { kept, dropped } = dedupeMealFrames([overhead, kiwi, mailer, near, sameFile, eye]);
    expect(kept.map((photo) => photo.id)).toEqual(["eye", "kiwi", "overhead"]);
    expect(dropped.map((item) => [item.frame.id, item.reason, item.matchedId])).toEqual([
      ["mailer", "burst", "eye"],
      ["copy", "same_sha256", "eye"],
      ["near", "near_dhash", "eye"],
    ]);
  });

  it("keeps two different dishes taken a second apart and still drops a hash-less copy", () => {
    const berries = stamp("berries", 0, "2026-11-29", { perceptualHash: "0000000000000000", contentSha256: "a".repeat(64) });
    const kiwi = stamp("kiwi", 1.1 / 60, "2026-11-29", { perceptualHash: "ffffffffffffffff", contentSha256: "b".repeat(64) });
    const copy = stamp("copy", 0.4 / 60, "2026-11-29", { contentSha256: "c".repeat(64) });
    const { kept, dropped } = dedupeMealFrames([berries, kiwi, copy]);
    expect(kept.map((photo) => photo.id)).toEqual(["berries", "kiwi"]);
    expect(dropped.map((item) => [item.frame.id, item.reason])).toEqual([["copy", "burst"]]);
  });

  it("matches a fresh photo to the closest similar plate inside the hour and not past it", () => {
    const plate = "0000000000000000";
    const logged = [
      stamp("lunch-photo", 0, "2026-11-29", { mealId: "lunch", perceptualHash: plate }),
      stamp("snack-photo", 90, "2026-11-29", { mealId: "snack", perceptualHash: "00000000000000ff" }),
    ];
    const secondAngle = stamp("second-angle", 20, "2026-11-29", { perceptualHash: plate });
    const later = stamp("later", 80, "2026-11-29", { perceptualHash: "00000000000000ff" });
    expect(nearestLoggedMeal([secondAngle], logged)?.mealId).toBe("lunch");
    expect(nearestLoggedMeal([later], logged)?.mealId).toBe("snack");
    expect(nearestLoggedMeal([stamp("no-hash", 20)], logged)).toBeNull();
    expect(nearestLoggedMeal([stamp("tomorrow", 20, "2026-11-30", { perceptualHash: plate })], logged)).toBeNull();
  });

  it("prefers the logged plate that looks like the new photo over a nearer clock time", () => {
    const fresh = stamp("fresh", 5, "2026-11-29", { perceptualHash: "0000000000000000" });
    const fries = stamp("fries", 4, "2026-11-29", { mealId: "fries", perceptualHash: "ffffffffffffffff" });
    const eggs = stamp("eggs", 0, "2026-11-29", { mealId: "eggs", perceptualHash: "0000000000000001" });
    expect(nearestLoggedMeal([fresh], [fries, eggs])?.mealId).toBe("eggs");

    const farEggs = stamp("far-eggs", 0, "2026-11-29", { mealId: "eggs", perceptualHash: "0f0f0f0f0f0f0f0f" });
    expect(hammingDistance(fresh.perceptualHash ?? "", fries.perceptualHash ?? "")).toBeGreaterThan(PHOTO_LIMITS.samePlateDistance);
    expect(hammingDistance(fresh.perceptualHash ?? "", farEggs.perceptualHash ?? "")).toBeGreaterThan(PHOTO_LIMITS.samePlateDistance);
    expect(nearestLoggedMeal([fresh], [fries, farEggs])).toBeNull();
  });

  it("uses the clock only to choose among plates that already look alike", () => {
    const fresh = stamp("fresh", 50, "2026-11-29", { perceptualHash: "0000000000000000" });
    const lunch = stamp("lunch", 10, "2026-11-29", { mealId: "lunch", perceptualHash: "0000000000000003" });
    const snack = stamp("snack", 40, "2026-11-29", { mealId: "snack", perceptualHash: "0000000000000007" });
    expect(hammingDistance("0000000000000000", "0000000000000003")).toBeLessThanOrEqual(PHOTO_LIMITS.samePlateDistance);
    expect(hammingDistance("0000000000000000", "0000000000000007")).toBeLessThanOrEqual(PHOTO_LIMITS.samePlateDistance);
    expect(nearestLoggedMeal([fresh], [lunch, snack])?.mealId).toBe("snack");
  });

  it("matches the 7:22 PM and 7:27 PM izakaya photos in either order when they are the same plate", () => {
    const earlier = Date.parse("2026-11-30T03:22:00.000Z");
    const later = Date.parse("2026-11-30T03:27:00.000Z");
    const earlyHash = "5555555555555555";
    const lateHash = "5555555555555554";
    const at = (id: string, capturedAtMs: number, hash: string, mealId?: string): MealPhotoStamp => ({
      id,
      capturedAtMs,
      localDate: "2026-11-29",
      perceptualHash: hash,
      ...(mealId ? { mealId } : {}),
    });
    expect(Math.abs(later - earlier)).toBeLessThanOrEqual(SAME_MEAL_WINDOW_MS);
    expect(hammingDistance(earlyHash, lateHash)).toBeLessThanOrEqual(PHOTO_LIMITS.samePlateDistance);
    expect(nearestLoggedMeal([at("p727", later, lateHash)], [at("p722", earlier, earlyHash, "meal-1")])?.mealId).toBe("meal-1");
    expect(nearestLoggedMeal([at("p722", earlier, earlyHash)], [at("p727", later, lateHash, "meal-1")])?.mealId).toBe("meal-1");
    expect(nearestLoggedMeal([at("p727", later, "ffffffffffffffff")], [at("p722", earlier, earlyHash, "meal-1")])).toBeNull();
    expect(mergedMealMessage("Japanese Tapas / Izakaya Meal")).toBe("Merged with Japanese Tapas / Izakaya Meal.");
  });

  it("does not nominate the logged salad for a later wrap with no visual overlap", () => {
    const saladAt = Date.parse("2026-12-01T20:17:16.243Z");
    const wrapAt = Date.parse("2026-12-01T20:23:37.074Z");
    const saladHash = "0000000000000000";
    const wrapHash = "ffffffffffffffff";
    expect(wrapAt - saladAt).toBeLessThanOrEqual(SAME_MEAL_WINDOW_MS);
    expect(hammingDistance(saladHash, wrapHash)).toBeGreaterThan(PHOTO_LIMITS.samePlateDistance);
    const salad = {
      id: "salad",
      capturedAtMs: saladAt,
      localDate: "2026-12-01",
      mealId: "01a23341-4b9c-74f0-9985-0fe50671b8f9",
      perceptualHash: saladHash,
    };
    const wrap = { id: "wrap", capturedAtMs: wrapAt, localDate: "2026-12-01", perceptualHash: wrapHash };
    expect(nearestLoggedMeal([wrap], [salad])).toBeNull();
    const secondAngle = { ...wrap, id: "salad-again", perceptualHash: "0000000000000001" };
    expect(nearestLoggedMeal([secondAngle], [salad])?.mealId).toBe(salad.mealId);
  });
});

describe("multi-photo vision parsing", () => {
  const mealFields = {
    classification: "meal",
    is_meal: true,
    confidence: 0.9,
    suggested_meal_type: "dinner",
    notes: null,
    reason: "Same table.",
    burn_kcal: null,
  };

  it("reads one deduplicated meal from several photos and a single-image payload", () => {
    const grouped = parseMealGroupVision(
      {
        same_meal: true,
        groups: [
          {
            photo_indexes: [0, 1],
            ...mealFields,
            meal_name: "Izakaya dinner",
            items: [
              item("Edamame", 180),
              item("Karaage", 420),
              item("Agedashi tofu", 220),
            ],
          },
        ],
      },
      2,
    );
    expect(grouped?.sameMeal).toBe(true);
    expect(grouped?.groups[0]?.photoIndexes).toEqual([0, 1]);
    expect(grouped?.groups[0]?.vision.items.map((entry) => entry.name)).toEqual(["Edamame", "Karaage", "Agedashi tofu"]);

    const single = parseMealGroupVision({ ...mealFields, meal_name: "Soup", items: [item("Soup", 120)] }, 1);
    expect(single?.sameMeal).toBe(true);
    expect(single?.groups[0]?.photoIndexes).toEqual([0]);
  });

  it("keeps separate meals when the model says the photos are not the same meal", () => {
    const parsed = parseMealGroupVision(
      {
        same_meal: false,
        groups: [
          { photo_indexes: [0], ...mealFields, meal_name: "Lunch", items: [item("Ramen", 640)] },
          { photo_indexes: [1], ...mealFields, meal_name: "Snack", items: [item("Cookie", 180)] },
        ],
      },
      2,
    );
    expect(parsed?.sameMeal).toBe(false);
    expect(parsed?.groups.map((group) => group.vision.meal_name)).toEqual(["Lunch", "Snack"]);
    expect(parsed?.unassigned).toEqual([]);
  });

  it("collapses a repeated dish when same_meal is set on more than one group", () => {
    const parsed = parseMealGroupVision(
      {
        same_meal: true,
        groups: [
          { photo_indexes: [0], ...mealFields, meal_name: "Dinner", items: [item("Edamame", 100), item("Karaage", 400)] },
          { photo_indexes: [1], ...mealFields, meal_name: "Dinner", items: [item("Edamame", 180), item("Tofu", 200)] },
        ],
      },
      2,
    );
    expect(parsed?.groups).toHaveLength(1);
    expect(parsed?.groups[0]?.vision.items.map((entry) => [entry.name, entry.calories_kcal])).toEqual([
      ["Edamame", 180],
      ["Karaage", 400],
      ["Tofu", 200],
    ]);
  });

  it("does not copy one estimate onto photos the model left out of the meal", () => {
    const partial = parseMealGroupVision(
      {
        same_meal: true,
        groups: [{ photo_indexes: [0, 1], ...mealFields, meal_name: "Ramen", items: [item("Ramen", 503)] }],
      },
      6,
    );
    expect(partial?.sameMeal).toBe(true);
    expect(partial?.groups[0]?.photoIndexes).toEqual([0, 1]);
    expect(partial?.unassigned).toEqual([2, 3, 4, 5]);
    expect(partial?.groups[0]?.vision.items.map((entry) => entry.calories_kcal)).toEqual([503]);

    const bare = parseMealGroupVision({ ...mealFields, meal_name: "Ramen", items: [item("Ramen", 503)] }, 6);
    expect(bare?.sameMeal).toBe(false);
    expect(bare?.groups[0]?.photoIndexes).toEqual([0]);
    expect(bare?.unassigned).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("meal photo ids", () => {
  it("keeps a legacy meal that only has photo_id", () => {
    const parsed = MealSchema.parse(legacyMeal());
    expect(parsed.photo_ids).toEqual([]);
    expect(parsed.photo_url).toBeNull();
    expect(parsed.photo_urls).toEqual([]);
    expect(mealPhotoIds(parsed)).toEqual(["photo-1"]);
    expect(mealPhotoIds({ photoId: "photo-1", photoIds: ["photo-1", "photo-2"] })).toEqual(["photo-1", "photo-2"]);
  });
});

function item(name: string, calories: number) {
  return {
    name,
    quantity: 1,
    unit: "serving",
    estimated_grams: 100,
    calories_kcal: calories,
    protein_g: 5,
    carbs_g: 5,
    fat_g: 5,
    confidence: 0.8,
  };
}

function legacyMeal() {
  return {
    id: "meal-legacy-1",
    name: "Soup",
    meal_type: "lunch",
    eaten_at: "2026-11-29T19:00:00.000Z",
    local_date: "2026-11-29",
    timezone: "America/Los_Angeles",
    calories_kcal: 120,
    protein_g: 5,
    carbs_g: 5,
    fat_g: 5,
    is_ai_estimate: true,
    is_user_edited: false,
    user_edited_at: null,
    created_at: "2026-11-29T19:00:00.000Z",
    updated_at: "2026-11-29T19:00:00.000Z",
    deleted_at: null,
    photo_id: "photo-1",
    items: [],
  };
}
