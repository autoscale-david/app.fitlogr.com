import { describe, expect, it } from "vitest";
import { foodsFromOtherMeals } from "./mealOverlap";

const eggMeal = { id: "egg", itemNames: ["Fried egg", "Cooking oil", "White rice"] };
const fries = ["Crinkle cut fries"];

describe("foods from another logged meal", () => {
  it("strips egg and rice from a fries update and keeps crab eggs, soup, and fruit", () => {
    const names = [
      "Crinkle cut fries",
      "Scrambled eggs with crab stick and rice",
      "Scrambled eggs with imitation crab",
      "Tomato soup",
      "Mixed fruit",
    ];
    const guard = foodsFromOtherMeals(names, fries, [eggMeal]);
    expect(guard.keep).toEqual([true, false, true, true, true]);
    expect(guard.attachMealId).toBeNull();
  });

  it("attaches a group that is only the already-logged egg meal", () => {
    const guard = foodsFromOtherMeals(["Scrambled eggs with crab stick and rice"], fries, [eggMeal]);
    expect(guard.keep).toEqual([false]);
    expect(guard.attachMealId).toBe("egg");
  });
});
