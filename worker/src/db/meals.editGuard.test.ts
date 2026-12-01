import { beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "../test/d1";
import { patchMeal, saveMeal } from "./meals";

const NOW = new Date("2026-12-01T03:45:50.867Z");
let database: D1Database;

beforeEach(async () => {
  database = createTestDb();
  const stamp = NOW.toISOString();
  await database
    .prepare("INSERT INTO users (id, google_sub, email, display_name, avatar_url, created_at, updated_at) VALUES (?, ?, ?, 'Test', NULL, ?, ?)")
    .bind("user-1", "sub-user-1", "user-1@example.com", stamp, stamp)
    .run();
});

describe("AI meals are not frozen by a stale client save", () => {
  it("preserves an unedited AI meal when the phone resends the same food", async () => {
    await insertAiMeal();
    const patched = await patchMeal(
      database,
      "user-1",
      "meal-ai-01",
      {
        name: "Mixed Family-Style Meal",
        eaten_at: "2026-12-01T03:12:41.025Z",
        local_date: "2026-11-30",
        timezone: "America/Los_Angeles",
        items: [item("item-fries", "Crinkle cut fries", 143)],
        user_edited: true,
      },
      NOW,
    );
    expect(patched.is_user_edited).toBe(false);
    expect(patched.is_ai_estimate).toBe(true);
    expect(patched.items.map((row) => row.id)).toEqual(["item-fries"]);
    const stored = await database
      .prepare("SELECT confidence, is_user_edited FROM meal_items WHERE id = 'item-fries'")
      .first<{ confidence: number; is_user_edited: number }>();
    expect(stored?.confidence).toBe(0.8);
    expect(stored?.is_user_edited).toBe(0);
  });

  it("preserves a newer AI item set when the phone sends the old ids", async () => {
    await insertAiMeal();
    const patched = await patchMeal(
      database,
      "user-1",
      "meal-ai-01",
      {
        name: "Mixed Family-Style Meal",
        items: [item("item-old", "Soup", 200)],
        base_updated_at: "2026-12-01T03:20:00.000Z",
      },
      NOW,
    );
    expect(patched.is_user_edited).toBe(false);
    expect(patched.items.map((row) => row.id)).toEqual(["item-fries"]);
    expect(patched.calories_kcal).toBe(143);
  });

  it("still saves a real change to the current items", async () => {
    await insertAiMeal();
    const patched = await patchMeal(
      database,
      "user-1",
      "meal-ai-01",
      { items: [item("item-fries", "Crinkle cut fries", 200)] },
      NOW,
    );
    expect(patched.is_user_edited).toBe(true);
    expect(patched.calories_kcal).toBe(200);
    const saved = await saveMeal(
      database,
      "user-1",
      {
        name: "Snack",
        eaten_at: NOW.toISOString(),
        local_date: "2026-11-30",
        timezone: "America/Los_Angeles",
        items: [item("item-bar", "Quest bar", 190)],
        user_edited: true,
      },
      NOW,
    );
    expect(saved.is_user_edited).toBe(true);
  });
});

async function insertAiMeal(): Promise<void> {
  const stamp = "2026-12-01T03:42:00.000Z";
  await database
    .prepare(
      `INSERT INTO meals (
         id, user_id, photo_id, name, meal_type, eaten_at, local_date, timezone,
         calories_kcal, protein_g, carbs_g, fat_g, ai_confidence, ai_notes,
         is_ai_estimate, is_user_edited, user_edited_at, created_at, updated_at, deleted_at
       ) VALUES ('meal-ai-01', 'user-1', NULL, 'Mixed Family-Style Meal', 'dinner', '2026-12-01T03:12:41.025Z', '2026-11-30', 'America/Los_Angeles',
         143, 2, 18, 7, 0.8, NULL, 1, 0, NULL, ?, ?, NULL)`,
    )
    .bind(stamp, stamp)
    .run();
  await database
    .prepare(
      `INSERT INTO meal_items (
         id, meal_id, user_id, sort_order, name, quantity, unit, estimated_grams,
         calories_kcal, protein_g, carbs_g, fat_g, confidence, is_user_edited, created_at, updated_at, deleted_at
       ) VALUES ('item-fries', 'meal-ai-01', 'user-1', 0, 'Crinkle cut fries', 1, 'serving', 50, 143, 2, 18, 7, 0.8, 0, ?, ?, NULL)`,
    )
    .bind(stamp, stamp)
    .run();
}

function item(id: string, name: string, calories: number) {
  return {
    id,
    name,
    quantity: 1,
    unit: "serving",
    calories_kcal: calories,
    protein_g: 2,
    carbs_g: 18,
    fat_g: 7,
  };
}
