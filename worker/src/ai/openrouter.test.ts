import { describe, expect, it } from "vitest";
import {
  DEFAULT_VISION_FALLBACK,
  DEFAULT_VISION_MODEL,
  FORCE_MEAL_INSTRUCTION,
  PACKAGED_SERVING_RULE,
  RETAIL_CONTEXT_RULE,
  analyzeMealGroupVision,
  analyzeMealVision,
  composeVisionPrompt,
  modelJsonFromCompletion,
  visionCompletionInit,
  visionConfigFromEnv,
  type VisionConfig,
} from "./openrouter";

const config: VisionConfig = {
  apiKey: "test-openrouter-key",
  baseUrl: "https://openrouter.ai/api/v1",
  model: DEFAULT_VISION_MODEL,
  fallbackModel: DEFAULT_VISION_FALLBACK,
  appUrl: "https://fitlogr.com",
};

const meal = {
  scene_check: "Plated chicken and rice bowl",
  console_windows: [],
  portion_notes: "Full 10in plate with chicken breast and cooked rice.",
  classification: "meal",
  is_meal: true,
  confidence: 0.93,
  meal_name: "Chicken rice bowl",
  suggested_meal_type: "lunch",
  notes: null,
  total_calories: 9999,
  items: [
    {
      name: "Chicken",
      quantity: 1,
      unit: "breast",
      estimated_grams: 150,
      calories_kcal: 100.4,
      protein_g: 20.2,
      carbs_g: 0,
      fat_g: 3.3,
      confidence: 0.8,
    },
    {
      name: "Rice",
      quantity: 1,
      unit: "cup",
      estimated_grams: 180,
      calories_kcal: 50.25,
      protein_g: 10.1,
      carbs_g: 5.1,
      fat_g: 1.2,
      confidence: 0.7,
    },
  ],
};

describe("openrouter vision", () => {
  it("validates structured JSON, drops model totals, and records token usage", async () => {
    const seen: Array<{ model: string; deny: boolean; keyInBody: boolean }> = [];
    const result = await analyzeMealVision(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      seen.push({
        model: body.model,
        deny: body.provider?.data_collection === "deny",
        keyInBody: String(init?.body).includes("test-openrouter-key"),
      });
      return Response.json({
        choices: [{ message: { content: JSON.stringify(meal) } }],
        usage: { prompt_tokens: 400, completion_tokens: 80, cost: 0.00021 },
      });
    }, config, jpeg());

    expect(seen).toEqual([{ model: DEFAULT_VISION_MODEL, deny: true, keyInBody: false }]);
    expect(result.analysis.items).toHaveLength(2);
    expect(result.analysis).not.toHaveProperty("total_calories");
    expect(result.analysis).not.toHaveProperty("scene_check");
    expect(result.analysis).not.toHaveProperty("console_windows");
    expect(result.analysis).not.toHaveProperty("portion_notes");
    expect(result.attempts[0]).toMatchObject({
      status: "ok",
      fallbackUsed: false,
      promptTokens: 400,
      completionTokens: 80,
      estimatedCostUsd: 0.00021,
    });
  });

  it("falls back when the primary model returns invalid JSON", async () => {
    const models: string[] = [];
    const result = await analyzeMealVision(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      models.push(body.model);
      if (body.model === config.model) {
        return Response.json({ choices: [{ message: { content: "not json" } }], usage: { prompt_tokens: 10, completion_tokens: 2 } });
      }
      return Response.json({
        choices: [{ message: { content: JSON.stringify(meal) } }],
        usage: { prompt_tokens: 12, completion_tokens: 8 },
      });
    }, config, jpeg());

    expect(models).toEqual([DEFAULT_VISION_MODEL, DEFAULT_VISION_FALLBACK]);
    expect(result.analysis.meal_name).toBe("Chicken rice bowl");
    expect(result.attempts.map((attempt) => attempt.status)).toEqual(["schema_error", "ok"]);
    expect(result.attempts[1]?.fallbackUsed).toBe(true);
    expect(result.attempts[1]?.estimatedCostUsd).toBeGreaterThan(0);
  });

  it("fails when every model errors", async () => {
    await expect(
      analyzeMealVision(async () => new Response("no", { status: 503 }), config, jpeg()),
    ).rejects.toMatchObject({ code: "AI_UPSTREAM_ERROR", attempts: [expect.objectContaining({ status: "upstream_error" }), expect.objectContaining({ status: "upstream_error", fallbackUsed: true })] });
  });

  it("asks the model to separate meals, workouts, and everything else", async () => {
    let prompt = "";
    await analyzeMealVision(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      prompt = body.messages[0].content[0].text;
      return Response.json({
        choices: [{ message: { content: JSON.stringify(meal) } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, cost: 0 },
      });
    }, config, jpeg());
    expect(prompt).toContain('"meal"');
    expect(prompt).toContain('"workout"');
    expect(prompt).toContain('"ignore"');
    expect(prompt).toContain("calories, cal, or kcal");
  });

  it("logs one sealed protein bar and still ignores a grocery aisle", () => {
    const single = composeVisionPrompt(1);
    const group = composeVisionPrompt(3);
    for (const prompt of [single, group]) {
      expect(prompt).toContain(PACKAGED_SERVING_RULE);
      expect(prompt).toContain(RETAIL_CONTEXT_RULE);
      expect(prompt).toContain("protein bar");
      expect(prompt).toContain("yogurt cup");
      expect(prompt).toContain("nutrition label");
      expect(prompt).toContain("shopping carts");
      expect(prompt).not.toContain("unopened retail");
      expect(prompt).not.toContain(FORCE_MEAL_INSTRUCTION);
    }
    expect(single).toContain("You classify one photo");
    expect(group).toContain("Deduplicate dishes");
    expect(group).toContain("does not make them one meal");
    expect(group).toContain("Do not combine unrelated foods");
    expect(group).toContain("extra food raises the total");
  });

  it("tells Analyze Now to estimate a borderline packaged serving", () => {
    const forced = composeVisionPrompt(1, true);
    expect(forced.startsWith(composeVisionPrompt(1))).toBe(true);
    expect(forced).toContain(FORCE_MEAL_INSTRUCTION);
    expect(forced).toContain("even when the case is borderline");
    expect(forced).toContain("Do not answer \"ignore\" only because the package is unopened");
    const init = visionCompletionInit(config, config.model, jpeg(), { forceMeal: true });
    const body = JSON.parse(String(init.body));
    expect(body.messages[0].content[0].text).toContain(FORCE_MEAL_INSTRUCTION);
    const plain = JSON.parse(String(visionCompletionInit(config, config.model, jpeg()).body));
    expect(plain.messages[0].content[0].text).not.toContain("The person asked to analyze this photo again");
  });

  it("tells the model the local capture time, other logged meals, and net-carb confidence", () => {
    const prompt = composeVisionPrompt(2, false, {
      capturedLocal: "7:07 PM (America/Los_Angeles)",
      otherMeals: ["Fried egg with rice"],
    });
    expect(prompt).toContain("7:07 PM (America/Los_Angeles)");
    expect(prompt).toContain("never from UTC");
    expect(prompt).toContain("Fried egg with rice");
    expect(prompt).toContain("must not be folded");
    expect(prompt).toContain("net carbs");
    expect(prompt).toContain("0.65");
    expect(prompt).toContain("typical profile");
  });

  it("accepts a console workout and an ignore photo", async () => {
    const payloads = [
      {
        classification: "workout",
        is_meal: false,
        confidence: 0.9,
        meal_name: "Bike",
        suggested_meal_type: null,
        notes: null,
        reason: "Console reads 153.",
        burn_kcal: 153,
        items: [],
      },
      {
        classification: "ignore",
        is_meal: false,
        confidence: 0.9,
        meal_name: null,
        suggested_meal_type: null,
        notes: null,
        reason: "Not food.",
        burn_kcal: 0,
        items: [],
      },
      {
        classification: "not_meal",
        is_meal: false,
        confidence: 0.9,
        meal_name: null,
        suggested_meal_type: null,
        notes: "A dog",
        items: [],
      },
    ];
    const seen: string[] = [];
    for (const payload of payloads) {
      const result = await analyzeMealVision(async () => {
        return Response.json({ choices: [{ message: { content: JSON.stringify(payload) } }] });
      }, config, jpeg());
      seen.push(result.analysis.classification);
    }
    expect(seen).toEqual(["workout", "ignore", "ignore"]);
  });

  it("reads the configured model and defaults to gemini-3.5-flash-lite with gpt-4.1-mini fallback", () => {
    expect(
      visionConfigFromEnv({
        OPENROUTER_API_KEY: "key",
      }),
    ).toMatchObject({ model: "google/gemini-3.5-flash-lite", fallbackModel: "openai/gpt-4.1-mini" });
  });

  it("sends every photo and asks the model to deduplicate one meal", async () => {
    const init = visionCompletionInit(config, config.model, [jpeg(), jpeg()]);
    const body = JSON.parse(String(init.body));
    const content = body.messages[0].content as { type: string; text?: string }[];
    expect(content.filter((part) => part.type === "image_url")).toHaveLength(2);
    expect(content[0]?.text).toContain("Deduplicate dishes");
    expect(content[0]?.text).toContain("same_meal");
    expect(content[0]?.text).toContain("same dish, plate, or bowl");
    expect(content[0]?.text).toContain("overlapping foods visible together in one frame");
    expect(content[0]?.text).toContain("Separate close-ups of different dishes, such as a salad and a wrap");
    expect(content[0]?.text).not.toContain("shared table spread");
    expect(content[0]?.text).toContain("primarily people");
    expect(content[0]?.text).toContain("keep that index out of every meal group");
    expect(content.some((part) => part.text === "Photo index 0.")).toBe(true);
    expect(content.some((part) => part.text === "Photo index 1.")).toBe(true);
    expect(String(init.body)).not.toContain("test-openrouter-key");

    const single = JSON.parse(String(visionCompletionInit(config, config.model, jpeg()).body));
    expect(single.messages[0].content).toHaveLength(2);
    expect(single.messages[0].content[0].text).toContain("You classify one photo");

    const parsed = await analyzeMealGroupVision(async () => {
      return Response.json({
        choices: [{
          message: {
            content: JSON.stringify({
              same_meal: false,
              groups: [
                { ...meal, meal_name: "Lunch", photo_indexes: [0] },
                { ...meal, meal_name: "Snack", photo_indexes: [1], items: [meal.items[0]] },
              ],
            }),
          },
        }],
        usage: { prompt_tokens: 10, completion_tokens: 4, cost: 0 },
      });
    }, config, [jpeg(), jpeg()]);
    expect(parsed.parsed.sameMeal).toBe(false);
    expect(parsed.parsed.groups.map((group) => group.vision.meal_name)).toEqual(["Lunch", "Snack"]);
  });

  it("extracts JSON cleanly even with trailing characters or preamble text", () => {
    expect(
      modelJsonFromCompletion({
        choices: [{ message: { content: 'Here is the JSON:\n{"classification":"ignore","burn_kcal":0}\\' } }],
      }),
    ).toEqual({ classification: "ignore", burn_kcal: 0 });
  });
});

function jpeg(): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
}
