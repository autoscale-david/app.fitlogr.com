import { describe, expect, it } from "vitest";
import { decideClientMealWrite, mealFormSnapshot } from "./mealWrite";

const fries = {
  id: "item-fries",
  name: "Crinkle cut fries",
  quantity: 1,
  calories_kcal: 143,
  protein_g: 2,
  carbs_g: 18,
  fat_g: 7,
};

describe("client meal writes", () => {
  it("does not mark an unchanged AI meal as edited", () => {
    const existing = {
      name: "Mixed Family-Style Meal",
      eatenAt: "2026-12-01T03:12:41.025Z",
      updatedAt: "2026-12-01T03:42:00.000Z",
      items: [fries],
    };
    expect(decideClientMealWrite(existing, { ...existing, userEdited: true, items: [fries] })).toBe("preserve");
  });

  it("still applies a manual patch that does not repeat item ids", () => {
    const existing = {
      name: "Lunch",
      updatedAt: "2026-11-23T20:00:00.000Z",
      items: [{ id: "rice", name: "Rice", quantity: 1, calories_kcal: 200, protein_g: 4, carbs_g: 40, fat_g: 1 }],
    };
    expect(
      decideClientMealWrite(existing, {
        name: "Lunch",
        items: [{ name: "Rice", calories_kcal: 150, protein_g: 4, carbs_g: 30, fat_g: 1 }],
      }),
    ).toBe("edit");
  });

  it("keeps a newer AI estimate when the phone sends the old item ids", () => {
    const existing = {
      name: "Mixed Family-Style Meal",
      updatedAt: "2026-12-01T03:42:00.000Z",
      items: [{ ...fries, id: "item-new", calories_kcal: 640 }],
    };
    const stale = {
      name: "Mixed Family-Style Meal",
      items: [{ ...fries, id: "item-old", calories_kcal: 503 }],
      baseUpdatedAt: "2026-12-01T03:20:00.000Z",
    };
    expect(decideClientMealWrite(existing, stale)).toBe("preserve");
  });

  it("applies a real edit of the current items and an explicit edit", () => {
    const existing = {
      name: "Mixed Family-Style Meal",
      updatedAt: "2026-12-01T03:42:00.000Z",
      items: [fries],
    };
    expect(
      decideClientMealWrite(existing, {
        name: existing.name,
        items: [{ ...fries, calories_kcal: 200 }],
      }),
    ).toBe("edit");
    expect(
      decideClientMealWrite(existing, {
        name: "Dinner",
        items: [{ ...fries, id: "replaced", calories_kcal: 200 }],
        userEdited: true,
      }),
    ).toBe("edit");
  });

  it("creates when there is no server meal", () => {
    expect(decideClientMealWrite(null, { name: "Snack", items: [fries], userEdited: true })).toBe("create");
  });

  it("treats an unchanged form as the same snapshot", () => {
    const foods = [{ id: "a", name: "Fries", quantity: 1, caloriesKcal: 143, proteinG: 2, carbsG: 18, fatG: 7 }];
    expect(mealFormSnapshot("Dinner", foods)).toBe(mealFormSnapshot("Dinner", foods));
    expect(mealFormSnapshot("Dinner", foods)).not.toBe(mealFormSnapshot("Dinner", [{ ...foods[0]!, caloriesKcal: 200 }]));
  });
});
