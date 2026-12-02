import { describe, expect, it } from "vitest";
import { MealVisionSchema } from "./photos";

const quest = {
  classification: "meal",
  is_meal: true,
  confidence: 1,
  meal_name: "Quest Pumpkin Pie bar",
  suggested_meal_type: "snack",
  notes: "Typical profile. The wrapper lists 4 g net carb plus fiber, not a full nutrition label.",
  reason: "Sealed protein bar.",
  burn_kcal: null,
  items: [
    {
      name: "Quest Pumpkin Pie bar",
      quantity: 1,
      unit: "bar",
      estimated_grams: 60,
      calories_kcal: 190,
      protein_g: 20,
      carbs_g: 22,
      fat_g: 7,
      confidence: 1,
    },
  ],
};

describe("packaged food macros", () => {
  it("stores net carbs and refuses confidence 1 for a typical profile", () => {
    const parsed = MealVisionSchema.parse(quest);
    expect(parsed.items[0]?.carbs_g).toBe(4);
    expect(parsed.items[0]?.calories_kcal).toBe(190);
    expect(parsed.items[0]?.confidence).toBeLessThanOrEqual(0.65);
    expect(parsed.confidence).toBeLessThanOrEqual(0.65);
  });

  it("shrinks total carbs when notes mention fiber and the calories are the printed ones", () => {
    const parsed = MealVisionSchema.parse({
      ...quest,
      notes: "Typical profile with sugar alcohols and fiber. Calories were not read from a nutrition label.",
    });
    expect(parsed.items[0]?.carbs_g).toBeLessThan(22);
    expect(parsed.items[0]?.calories_kcal).toBe(190);
    expect(parsed.confidence).toBeLessThanOrEqual(0.65);
  });

  it("stores net carbs for a 200 kcal label whose fiber and sugar alcohols miss the old 15 percent gate", () => {
    const parsed = MealVisionSchema.parse({
      classification: "meal",
      is_meal: true,
      confidence: 0.98,
      meal_name: "Protein Bar",
      suggested_meal_type: "dinner",
      notes: "Read directly from the nutrition label: 200 kcal, 7g total fat, 20g total carbs (3g fiber, 1g total sugars, 5g sugar alcohols), 20g protein.",
      reason: "The photo shows a packaged protein bar with a clearly readable nutrition facts panel.",
      burn_kcal: null,
      items: [
        {
          name: "Protein Bar",
          quantity: 1,
          unit: "bar",
          estimated_grams: 55,
          calories_kcal: 200,
          protein_g: 20,
          carbs_g: 20,
          fat_g: 7,
          confidence: 0.98,
        },
      ],
    });
    expect(parsed.items[0]?.calories_kcal).toBe(200);
    expect(parsed.items[0]?.protein_g).toBe(20);
    expect(parsed.items[0]?.fat_g).toBe(7);
    expect(parsed.items[0]?.carbs_g).toBe(12);
    expect(parsed.confidence).toBe(0.98);
    expect(parsed.items[0]?.confidence).toBe(0.98);
  });

  it("keeps a label read at full confidence when the macros already agree", () => {
    const parsed = MealVisionSchema.parse({
      ...quest,
      notes: "Calories read from the nutrition label.",
      confidence: 1,
      items: [{ ...quest.items[0], carbs_g: 4, confidence: 1 }],
    });
    expect(parsed.items[0]?.carbs_g).toBe(4);
    expect(parsed.items[0]?.confidence).toBe(1);
    expect(parsed.confidence).toBe(1);
  });
});
