import { describe, expect, it } from "vitest";
import {
  CALORIE_MULTIPLIER_TICKS,
  FALLBACK_SLIDER_BASE_KCAL,
  MAX_ITEM_KCAL,
  MAX_MACRO_G,
  applyCalorieMultiplier,
  applyExactCalories,
  applyMacroSplit,
  commitFoodName,
  foodItemEdited,
  caloriesForMultiplier,
  fractionsFromGrams,
  fractionsFromThumbs,
  gramsFromLockedCalories,
  macroPercents,
  moveMacroThumb,
  multiplierForCalories,
  multiplierTickLabel,
  multiplierToPosition,
  positionToMultiplier,
  rollupMealTotals,
  scaledGrams,
  scaledQuantity,
  scaleItemCalories,
  sliderBaselineKcal,
  snapMultiplier,
} from "./mealEdit";

const yogurt = { protein: 0.2, carbs: 0.5, fat: 0.3 };

describe("calorie multiplier scale", () => {
  it("uses an even piecewise track centered on 1.0x", () => {
    expect(CALORIE_MULTIPLIER_TICKS.map((tick) => tick.position)).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect(CALORIE_MULTIPLIER_TICKS.map((tick) => tick.multiplier)).toEqual([0.5, 0.75, 1, 1.5, 2]);
    for (const tick of CALORIE_MULTIPLIER_TICKS) {
      expect(positionToMultiplier(tick.position)).toBe(tick.multiplier);
      expect(multiplierToPosition(tick.multiplier)).toBe(tick.position);
    }
    expect(positionToMultiplier(0.125)).toBeCloseTo(0.625);
    expect(positionToMultiplier(0.625)).toBeCloseTo(1.25);
  });

  it("round-trips position and multiplier and clamps the ends", () => {
    for (const position of [0, 0.1, 0.25, 0.33, 0.5, 0.66, 0.75, 0.9, 1]) {
      expect(multiplierToPosition(positionToMultiplier(position))).toBeCloseTo(position, 10);
    }
    expect(positionToMultiplier(-0.4)).toBe(0.5);
    expect(positionToMultiplier(1.8)).toBe(2);
    expect(multiplierToPosition(0.1)).toBe(0);
    expect(multiplierToPosition(9)).toBe(1);
    expect(positionToMultiplier(Number.NaN)).toBe(0.5);
  });

  it("snaps only the center of the track to 1.0x", () => {
    expect(snapMultiplier(1)).toBe(1);
    expect(snapMultiplier(1.05)).toBe(1);
    expect(snapMultiplier(0.97)).toBe(1);
    expect(snapMultiplier(0.96)).toBe(0.96);
    expect(snapMultiplier(1.2)).toBe(1.2);
    expect(snapMultiplier(0.9)).toBe(0.9);
    expect(snapMultiplier(Number.NaN)).toBe(1);
  });

  it("labels the center tick with the baseline and does not repeat 1.0x", () => {
    expect(multiplierTickLabel(0.5, 360)).toBe("0.5x");
    expect(multiplierTickLabel(0.75, 360)).toBe("0.75x");
    expect(multiplierTickLabel(1, 360)).toBe("1.0x (360)");
    expect(multiplierTickLabel(1.5, 360)).toBe("1.5x");
    expect(multiplierTickLabel(2, 360)).toBe("2.0x");
    expect(multiplierTickLabel(1, 0)).toBe(`1.0x (${FALLBACK_SLIDER_BASE_KCAL})`);
  });

  it("steps calories to the nearest 5 and keeps the real baseline at 1.0x", () => {
    expect(caloriesForMultiplier(360, 0.5)).toBe(180);
    expect(caloriesForMultiplier(360, 0.75)).toBe(270);
    expect(caloriesForMultiplier(360, 1)).toBe(360);
    expect(caloriesForMultiplier(360, 1.5)).toBe(540);
    expect(caloriesForMultiplier(360, 2)).toBe(720);
    expect(caloriesForMultiplier(363, 1)).toBe(363);
    expect(caloriesForMultiplier(363, 1.5)).toBe(545);
    expect(caloriesForMultiplier(360, 0.62)).toBe(225);
    expect(caloriesForMultiplier(360, 9)).toBe(720);
    expect(caloriesForMultiplier(360, 0.1)).toBe(180);
  });

  it("gives a zero or tiny baseline a usable range instead of sticking at 0", () => {
    expect(sliderBaselineKcal(0)).toBe(FALLBACK_SLIDER_BASE_KCAL);
    expect(sliderBaselineKcal(3)).toBe(FALLBACK_SLIDER_BASE_KCAL);
    expect(sliderBaselineKcal(Number.NaN)).toBe(FALLBACK_SLIDER_BASE_KCAL);
    expect(sliderBaselineKcal(-20)).toBe(FALLBACK_SLIDER_BASE_KCAL);
    expect(caloriesForMultiplier(0, 0.5)).toBe(20);
    expect(caloriesForMultiplier(0, 1)).toBe(40);
    expect(caloriesForMultiplier(0, 2)).toBe(80);
    expect(caloriesForMultiplier(0, 2)).toBeGreaterThan(caloriesForMultiplier(0, 0.5));
    expect(caloriesForMultiplier(4, 2)).toBe(80);
    expect(sliderBaselineKcal(10)).toBe(10);
    expect(sliderBaselineKcal(360.4)).toBe(360);
  });

  it("parks the thumb on the calories currently shown", () => {
    expect(multiplierForCalories(360, 360)).toBe(1);
    expect(multiplierForCalories(360, 180)).toBe(0.5);
    expect(multiplierForCalories(360, 540)).toBe(1.5);
    expect(multiplierForCalories(360, 720)).toBe(2);
    expect(multiplierForCalories(363.4, 363.4)).toBe(1);
    expect(multiplierForCalories(0, 0)).toBe(0.5);
    expect(multiplierToPosition(multiplierForCalories(360, 430))).toBeCloseTo(multiplierToPosition(430 / 360), 8);
  });
});

describe("locked-calorie macro split", () => {
  it("matches the 360 kcal 20/50/30 gram conversion", () => {
    expect(gramsFromLockedCalories(360, yogurt)).toEqual({ proteinG: 18, carbsG: 45, fatG: 12 });
    expect(macroPercents(yogurt)).toEqual({ protein: 20, carbs: 50, fat: 30 });
    const fromGrams = fractionsFromGrams(18, 45, 12);
    expect(fromGrams.protein).toBeCloseTo(0.2, 10);
    expect(fromGrams.carbs).toBeCloseTo(0.5, 10);
    expect(fromGrams.fat).toBeCloseTo(0.3, 10);
  });

  it("keeps percentages summing to 100, including empty and one-macro splits", () => {
    const cases = [
      { protein: 0, carbs: 0, fat: 0 },
      { protein: 1, carbs: 0, fat: 0 },
      { protein: 0, carbs: 0, fat: 1 },
      { protein: 0.2, carbs: 0.5, fat: 0.3 },
      { protein: 1 / 3, carbs: 1 / 3, fat: 1 / 3 },
      { protein: 0.01, carbs: 0.01, fat: 0.98 },
      fractionsFromGrams(0, 0, 0),
      fractionsFromGrams(-4, 0, 0),
    ];
    for (const fractions of cases) {
      const percents = macroPercents(fractions);
      expect(percents.protein + percents.carbs + percents.fat).toBe(100);
      expect(percents.protein).toBeGreaterThanOrEqual(0);
      expect(percents.carbs).toBeGreaterThanOrEqual(0);
      expect(percents.fat).toBeGreaterThanOrEqual(0);
    }
    expect(macroPercents(fractionsFromGrams(0, 0, 0))).toEqual({ protein: 34, carbs: 33, fat: 33 });
  });

  it("clamps thumbs so they never cross and the split still sums to 1", () => {
    expect(moveMacroThumb(0.25, 0.6, "protein", 0.95)).toEqual({ left: 0.6, right: 0.6 });
    expect(moveMacroThumb(0.25, 0.6, "fat", 0.05)).toEqual({ left: 0.25, right: 0.25 });
    expect(moveMacroThumb(0.25, 0.6, "protein", -1)).toEqual({ left: 0, right: 0.6 });
    expect(moveMacroThumb(0.25, 0.6, "fat", 4)).toEqual({ left: 0.25, right: 1 });
    expect(moveMacroThumb(0.2, 0.7, "protein", 0.4)).toEqual({ left: 0.4, right: 0.7 });

    const crossed = applyMacroSplit(360, 0.9, 0.2);
    expect(crossed.left).toBeLessThanOrEqual(crossed.right);
    expect(crossed.caloriesKcal).toBe(360);
    expect(crossed.fractions.protein + crossed.fractions.carbs + crossed.fractions.fat).toBeCloseTo(1, 8);
    expect(macroPercents(crossed.fractions).protein + macroPercents(crossed.fractions).carbs + macroPercents(crossed.fractions).fat).toBe(100);
  });

  it("locks calories and recalculates grams from the new boundaries", () => {
    const widerProtein = applyMacroSplit(360, 0.4, 0.7);
    expect(widerProtein.caloriesKcal).toBe(360);
    expect(widerProtein.proteinG).toBe(36);
    expect(widerProtein.carbsG).toBe(27);
    expect(widerProtein.fatG).toBe(12);
    expect(macroPercents(widerProtein.fractions)).toEqual({ protein: 40, carbs: 30, fat: 30 });

    const widerCarbs = applyMacroSplit(360.4, 0.2, 0.9);
    expect(widerCarbs.caloriesKcal).toBe(360.4);
    expect(widerCarbs.proteinG).toBe(Math.round((360.4 * 0.2) / 4));
    expect(widerCarbs.carbsG).toBe(Math.round((360.4 * 0.7) / 4));
    expect(widerCarbs.fatG).toBe(Math.round((360.4 * 0.1) / 9));
  });

  it("keeps a zero-calorie item at 0 grams while the percentages still sum to 100", () => {
    const split = applyMacroSplit(0, 0.2, 0.5);
    expect(split.caloriesKcal).toBe(0);
    expect(split.proteinG).toBe(0);
    expect(split.carbsG).toBe(0);
    expect(split.fatG).toBe(0);
    expect(macroPercents(split.fractions)).toEqual({ protein: 20, carbs: 30, fat: 50 });
    expect(applyMacroSplit(-5, 0.2, 0.5).caloriesKcal).toBe(0);
    expect(gramsFromLockedCalories(Number.NaN, yogurt)).toEqual({ proteinG: 0, carbsG: 0, fatG: 0 });
  });

  it("scales grams with the locked split and restores the baseline at 1.0x", () => {
    const baseline = { caloriesKcal: 360, proteinG: 18.4, carbsG: 45, fatG: 12 };
    const fractions = fractionsFromGrams(18, 45, 12);
    expect(applyCalorieMultiplier(baseline, 1, fractions, false)).toEqual(baseline);
    expect(applyCalorieMultiplier(baseline, 1.02, fractions, false)).toEqual(baseline);

    const up = applyCalorieMultiplier(baseline, 1.5, fractions, false);
    expect(up).toEqual({ caloriesKcal: 540, proteinG: 27, carbsG: 68, fatG: 18 });
    expect(macroPercents(fractionsFromGrams(up.proteinG, up.carbsG, up.fatG))).toEqual({ protein: 20, carbs: 50, fat: 30 });

    const doubled = scaleItemCalories(360, 2, yogurt);
    expect(doubled).toMatchObject({ caloriesKcal: 720, proteinG: 36, carbsG: 90, fatG: 24, multiplier: 2 });
    expect(macroPercents(fractionsFromGrams(doubled.proteinG, doubled.carbsG, doubled.fatG))).toEqual({
      protein: 20,
      carbs: 50,
      fat: 30,
    });

    const editedSplit = { protein: 0.5, carbs: 0.3, fat: 0.2 };
    expect(applyCalorieMultiplier(baseline, 1, editedSplit, true)).toEqual({
      caloriesKcal: 360,
      proteinG: 45,
      carbsG: 27,
      fatG: 8,
    });
  });

  it("lets a zero-calorie item leave 0 without changing an untouched 1.0x read of a real baseline", () => {
    const fractions = fractionsFromGrams(0, 0, 0);
    const scaled = scaleItemCalories(0, 2, fractions);
    expect(scaled.caloriesKcal).toBe(80);
    expect(scaled.proteinG + scaled.carbsG + scaled.fatG).toBeGreaterThan(0);
    expect(applyCalorieMultiplier({ caloriesKcal: 0, proteinG: 0, carbsG: 0, fatG: 0 }, 0.5, fractions, false).caloriesKcal).toBe(20);
  });

  it("clamps calories and grams to the amounts the server will store", () => {
    expect(caloriesForMultiplier(15000, 2)).toBe(MAX_ITEM_KCAL);
    expect(gramsFromLockedCalories(MAX_ITEM_KCAL, { protein: 1, carbs: 0, fat: 0 }).proteinG).toBe(MAX_MACRO_G);
    expect(gramsFromLockedCalories(MAX_ITEM_KCAL, { protein: 0, carbs: 0, fat: 1 }).fatG).toBe(MAX_MACRO_G);
  });
});

describe("meal total rollup", () => {
  it("sums slider items the same way a meal total is stored", () => {
    const tea = { caloriesKcal: 160, proteinG: 1, carbsG: 38, fatG: 0 };
    const meal = rollupMealTotals([
      { caloriesKcal: 360, proteinG: 18, carbsG: 45, fatG: 12 },
      tea,
    ]);
    expect(meal).toEqual({ caloriesKcal: 520, proteinG: 19, carbsG: 83, fatG: 12 });

    const scaled = scaleItemCalories(360, 2, fractionsFromGrams(18, 45, 12));
    expect(rollupMealTotals([scaled, tea]).caloriesKcal).toBe(160 + scaled.caloriesKcal);
  });

  it("rounds the running total to one decimal and ignores empty input", () => {
    expect(rollupMealTotals([])).toEqual({ caloriesKcal: 0, proteinG: 0, carbsG: 0, fatG: 0 });
    expect(
      rollupMealTotals([
        { caloriesKcal: 10.24, proteinG: 1.15, carbsG: 2.04, fatG: 0.16 },
        { caloriesKcal: 10.26, proteinG: 1.16, carbsG: 2.06, fatG: 0.15 },
      ]),
    ).toEqual({ caloriesKcal: 20.5, proteinG: 2.3, carbsG: 4.1, fatG: 0.3 });
  });

  it("keeps a zero-calorie item from erasing the rest of the meal", () => {
    const total = rollupMealTotals([
      { caloriesKcal: 0, proteinG: 0, carbsG: 0, fatG: 0 },
      scaleItemCalories(160, 0.5, fractionsFromThumbs(0, 1)),
    ]);
    expect(total.caloriesKcal).toBe(80);
    expect(total.caloriesKcal).toBeGreaterThan(0);
  });
});

describe("exact calorie entry", () => {
  const ramen = { caloriesKcal: 470, proteinG: 34, carbsG: 55, fatG: 13 };
  const split = fractionsFromGrams(34, 55, 13);

  it("recalculates grams from the locked split and keeps a typed value outside 0.5x–2.0x", () => {
    const doubled = applyExactCalories(ramen, ramen, 940, split, false);
    expect(doubled.caloriesKcal).toBe(940);
    expect(doubled).toEqual({ caloriesKcal: 940, ...gramsFromLockedCalories(940, split) });
    expect(multiplierForCalories(470, doubled.caloriesKcal)).toBeLessThanOrEqual(2);

    const above = applyExactCalories(ramen, ramen, 2000, split, false);
    expect(above.caloriesKcal).toBe(2000);
    expect(multiplierForCalories(470, above.caloriesKcal)).toBe(2);
    expect(above.proteinG).toBe(gramsFromLockedCalories(2000, split).proteinG);

    const below = applyExactCalories(ramen, ramen, 10, split, false);
    expect(below.caloriesKcal).toBe(10);
    expect(multiplierForCalories(470, below.caloriesKcal)).toBe(0.5);
  });

  it("clears grams at 0 kcal and does not treat display rounding as an edit", () => {
    expect(applyExactCalories(ramen, ramen, 0, split, false)).toEqual({ caloriesKcal: 0, proteinG: 0, carbsG: 0, fatG: 0 });
    expect(applyExactCalories(ramen, ramen, Number.NaN, split, false).caloriesKcal).toBe(0);

    const stored = { caloriesKcal: 470.4, proteinG: 33.6, carbsG: 54.6, fatG: 12.6 };
    expect(foodItemEdited("Seafood Ramen (large)", "Seafood Ramen (large)", stored, stored)).toBe(false);
    expect(foodItemEdited("Seafood Ramen (large)", "Seafood Ramen (large)", { ...stored, caloriesKcal: 470 }, stored)).toBe(false);
    expect(foodItemEdited("Seafood Ramen (large)", "Seafood Ramen (large)", ramen, ramen)).toBe(false);
    expect(foodItemEdited("Seafood Ramen (large)", "  Seafood Ramen (large)  ", ramen, ramen)).toBe(false);
    expect(foodItemEdited("Seafood Ramen", "Seafood Ramen (large)", ramen, ramen)).toBe(true);
    expect(foodItemEdited("Seafood Ramen (large)", "Seafood Ramen (large)", { ...ramen, caloriesKcal: 500 }, ramen)).toBe(true);
    expect(foodItemEdited("Seafood Ramen (large)", "Seafood Ramen (large)", { ...ramen, proteinG: 40 }, ramen)).toBe(true);
    expect(foodItemEdited("Seafood Ramen (large)", "Seafood Ramen (large)", { ...ramen, proteinG: 33.64 }, { ...ramen, proteinG: 33.6 })).toBe(false);
    expect(foodItemEdited("Seafood Ramen (large)", "Seafood Ramen (large)", { ...ramen, proteinG: 34 }, { ...ramen, proteinG: 33.6 })).toBe(true);
    expect(applyExactCalories(ramen, ramen, 472, split, false).caloriesKcal).toBe(472);
    expect(applyExactCalories(stored, stored, 470, split, false)).toEqual(stored);
    expect(commitFoodName("Seafood Ramen (large)", "   ")).toBe("Seafood Ramen (large)");
    expect(commitFoodName("Seafood Ramen (large)", "  Ramen bowl  ")).toBe("Ramen bowl");
  });

  it("restores the loaded macros when the typed kcal matches the baseline and the split is unchanged", () => {
    const changed = { caloriesKcal: 600, proteinG: 40, carbsG: 70, fatG: 16 };
    expect(applyExactCalories(ramen, changed, 470, split, false)).toEqual(ramen);
    const resplit = applyExactCalories(ramen, changed, 470, { protein: 0.5, carbs: 0.25, fat: 0.25 }, true);
    expect(resplit.caloriesKcal).toBe(470);
    expect(resplit.proteinG).toBe(Math.round((470 * 0.5) / 4));
  });
});

describe("portion scaling", () => {
  it("scales quantity and grams with the calorie ratio and leaves tiny baselines alone", () => {
    expect(scaledQuantity(1, 360, 720)).toBe(2);
    expect(scaledQuantity(2, 360, 180)).toBe(1);
    expect(scaledQuantity(1, 360, 360)).toBe(1);
    expect(scaledQuantity(1, 0, 40)).toBe(1);
    expect(scaledQuantity(1, 8, 80)).toBe(1);
    expect(scaledGrams(200, 360, 540)).toBe(300);
    expect(scaledGrams(100, 360, 180)).toBe(50);
    expect(scaledGrams(null, 360, 720)).toBeNull();
    expect(scaledGrams(10, 4, 80)).toBe(10);
  });
});
