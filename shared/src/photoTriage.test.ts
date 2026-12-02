import { describe, expect, it } from "vitest";
import { peopleDominantWithoutFood, PHOTO_TRIAGE_POLICY, sendsForAnalysis, triage } from "./photoTriage";

describe("photo triage", () => {
  it("sends food at the food threshold and workouts at the workout threshold", () => {
    expect(triage([{ id: "food", confidence: 0.2 }]).verdict).toBe("food");
    expect(triage([{ id: "banana_bread", confidence: 0.2 }]).verdict).toBe("food");
    expect(triage([{ id: "treadmill", confidence: 0.3 }]).verdict).toBe("workout");
    expect(triage([{ id: "exercise_machine", confidence: 0.3 }]).verdict).toBe("workout");
    expect(triage([{ id: "chopsticks", confidence: 0.4 }]).verdict).toBe("food");
  });

  it("does not send a screenshot as a workout, and still sends a screen", () => {
    const shot = triage([{ id: "screenshot", confidence: 0.89 }]);
    expect(shot.verdict).not.toBe("workout");
    expect(sendsForAnalysis(shot.verdict)).toBe(false);
    expect(triage([{ id: "screen", confidence: 0.89 }]).verdict).toBe("workout");
  });

  it("sends takeout box + drink photos labeled with tableware, utensil, cup, and container cues", () => {
    const takeoutLabels = [
      { id: "container", confidence: 0.77 },
      { id: "carton", confidence: 0.77 },
      { id: "tableware", confidence: 0.75 },
      { id: "utensil", confidence: 0.75 },
      { id: "cup", confidence: 0.75 },
      { id: "structure", confidence: 0.59 },
      { id: "furniture", confidence: 0.55 },
      { id: "table", confidence: 0.55 },
    ];
    const result = triage(takeoutLabels);
    expect(result.verdict).toBe("food");
    expect(sendsForAnalysis(result.verdict)).toBe(true);
  });

  it("sends a wrapped bar labeled only as container and carton, including the 19% case", () => {
    const quiet = triage([
      { id: "container", confidence: 0.19 },
      { id: "carton", confidence: 0.19 },
    ]);
    expect(quiet.verdict).toBe("uncertain");
    expect(sendsForAnalysis(quiet.verdict)).toBe(true);

    const confident = triage([
      { id: "container", confidence: 0.8 },
      { id: "carton", confidence: 0.7 },
    ]);
    expect(confident.verdict).toBe("uncertain");
    expect(confident.matched).toContain("container");
    expect(sendsForAnalysis(confident.verdict)).toBe(true);

    for (const id of ["packaged goods", "label", "nutrition_facts", "wrapper", "yogurt_cup"]) {
      const result = triage([{ id, confidence: 0.62 }]);
      expect(result.verdict).toBe("uncertain");
      expect(sendsForAnalysis(result.verdict)).toBe(true);
    }
  });

  it("does not send a photo just because a container label is noise next to something else", () => {
    const result = triage([
      { id: "dog", confidence: 0.95 },
      { id: "container", confidence: 0.1 },
    ]);
    expect(result.verdict).toBe("not_relevant");
    expect(sendsForAnalysis(result.verdict)).toBe(false);
  });

  it("treats takeout carton/container paired with table context as uncertain so it is analyzed", () => {
    const result = triage([
      { id: "container", confidence: 0.77 },
      { id: "carton", confidence: 0.72 },
      { id: "table", confidence: 0.55 },
    ]);
    expect(result.verdict).toBe("uncertain");
    expect(sendsForAnalysis(result.verdict)).toBe(true);
  });

  it("keeps dining and drinkware signals like bowl, plate, mug, and chopsticks", () => {
    for (const id of ["bowl", "plate", "mug", "chopsticks", "cutlery", "fork", "spoon", "bottle", "glass"]) {
      const result = triage([{ id, confidence: 0.5 }]);
      expect(result.verdict).toBe("food");
      expect(sendsForAnalysis(result.verdict)).toBe(true);
    }
  });

  it("does not false-positive on eyewear or unrelated high-confidence objects", () => {
    expect(triage([{ id: "sunglasses", confidence: 0.9 }, { id: "person", confidence: 0.85 }]).verdict).toBe("not_relevant");
    expect(triage([{ id: "car", confidence: 0.92 }, { id: "road", confidence: 0.8 }]).verdict).toBe("not_relevant");
  });

  it("keeps a weak or low-confidence photo for analysis", () => {
    expect(triage([{ id: "food", confidence: 0.05 }, { id: "dog", confidence: 0.9 }]).verdict).toBe("uncertain");
    expect(triage([{ id: "dog", confidence: 0.29 }]).verdict).toBe("uncertain");
    expect(triage([]).verdict).toBe("uncertain");
    expect(sendsForAnalysis("uncertain")).toBe(true);
  });

  it("drops a photo only when something else is clearly more confident", () => {
    const result = triage([{ id: "dog", confidence: 0.91 }, { id: "food", confidence: 0.04 }]);
    expect(result.verdict).toBe("not_relevant");
    expect(sendsForAnalysis(result.verdict)).toBe(false);
  });

  it("does not send a people portrait when the only food cues are tableware, utensils, or glasses", () => {
    const portrait = [
      { id: "people", confidence: 0.9677735567092896 },
      { id: "adult", confidence: 0.9677734375 },
      { id: "structure", confidence: 0.7560818791389465 },
      { id: "furniture", confidence: 0.7451202869415283 },
      { id: "table", confidence: 0.7451171875 },
      { id: "tableware", confidence: 0.5271731615066528 },
      { id: "utensil", confidence: 0.5271731615066528 },
      { id: "drinking_glass", confidence: 0.5263671875 },
    ];
    const result = triage(portrait);
    expect(result.verdict).toBe("not_relevant");
    expect(sendsForAnalysis(result.verdict)).toBe(false);
    expect(peopleDominantWithoutFood(portrait)).toBe(true);
    expect(triage([{ id: "people", confidence: 0.9 }, { id: "plate", confidence: 0.6 }, { id: "glass", confidence: 0.5 }]).verdict).toBe("not_relevant");
    expect(triage([{ id: "adult", confidence: 0.8 }, { id: "drinking_glass", confidence: 0.9 }]).verdict).toBe("not_relevant");
  });

  it("still sends a portrait when a real food noun is also above the food threshold", () => {
    const withSalad = triage([
      { id: "people", confidence: 0.97 },
      { id: "adult", confidence: 0.96 },
      { id: "tableware", confidence: 0.53 },
      { id: "salad", confidence: 0.24 },
    ]);
    expect(withSalad.verdict).toBe("food");
    expect(sendsForAnalysis(withSalad.verdict)).toBe(true);
    expect(peopleDominantWithoutFood([
      { id: "people", confidence: 0.97 },
      { id: "taco", confidence: 0.6 },
      { id: "drinking_glass", confidence: 0.4 },
    ])).toBe(false);
    expect(triage([{ id: "people", confidence: 0.79 }, { id: "tableware", confidence: 0.53 }]).verdict).toBe("food");
    expect(triage([{ id: "people", confidence: 0.9 }, { id: "food", confidence: 0.19 }]).verdict).toBe("not_relevant");
  });

  it("can stop sending uncertain photos by changing one flag", () => {
    const strict = { ...PHOTO_TRIAGE_POLICY, sendUncertain: false };
    expect(sendsForAnalysis(triage([], strict).verdict, strict)).toBe(false);
    expect(sendsForAnalysis("food", strict)).toBe(true);
  });
});
