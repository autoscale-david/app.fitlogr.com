import { describe, expect, it } from "vitest";
import { isFinalAudit, runPipeline, type AnalyzeOutcome, type PipelinePhoto, type PipelineRow } from "./pipeline";

const DAY = 24 * 60 * 60 * 1000;

function photo(id: string, daysAgo: number, screenshot = false): PipelinePhoto {
  return { id, capturedAtMs: Date.UTC(2026, 10, 26) - daysAgo * DAY, screenshot };
}

function meal(id: string): PipelineRow {
  return {
    id,
    capturedAtMs: photo(id, 1).capturedAtMs,
    captureDate: "2026-11-25",
    source: "library",
    verdict: "food",
    labels: [{ id: "food", confidence: 0.9 }],
    classifierId: "stub",
    policyVersion: "1",
    classifiedAt: "2026-11-25T00:00:00.000Z",
    aiState: "meal",
    classification: "meal",
    confidence: 0.9,
    estimate: { name: "Already logged" },
    remotePhotoId: "remote-1",
    mealId: "meal-1",
    error: null,
  };
}

describe("photo pipeline", () => {
  it("analyses newest captures first and leaves a final row untouched", async () => {
    const older = photo("older", 3);
    const newer = photo("newer", 0);
    const done = meal("done");
    const snapshot = structuredClone(done);
    const rows = new Map<string, PipelineRow>([[done.id, done]]);
    const classified: string[] = [];
    const analysed: string[] = [];
    const result = await runPipeline({
      discovered: [older, donePhoto(done), newer],
      rows,
      nowMs: Date.UTC(2026, 10, 26, 18),
      budgetMs: Infinity,
      resumeAtMs: null,
      source: "library",
      classifierId: "stub-pass-all",
      policyVersion: "pass-all",
      classify: async (item) => {
        classified.push(item.id);
        return { labels: [{ id: "food", confidence: 1 }] };
      },
      decide: () => ({ verdict: "food", send: true }),
      analyze: async (item) => {
        analysed.push(item.id);
        return { kind: "meal", name: item.id, kcal: 100, mealId: `m-${item.id}`, remotePhotoId: `p-${item.id}` };
      },
      toLocalDate: () => "2026-11-26",
      clock: () => 0,
    });
    expect(classified).toEqual(["newer", "older"]);
    expect(analysed).toEqual(["newer", "older"]);
    expect(rows.get("done")).toEqual(snapshot);
    expect(result.logged.map((item) => item.name)).toEqual(["newer", "older"]);
    expect(result.counts.meals).toBe(2);
  });

  it("reanalyzes a finished photo when the day is rebuilt", async () => {
    const done = meal("done");
    const rows = new Map<string, PipelineRow>([[done.id, done]]);
    const analysed: string[] = [];
    await runPipeline({
      discovered: [donePhoto(done)],
      rows,
      nowMs: Date.UTC(2026, 10, 26, 18),
      budgetMs: Infinity,
      resumeAtMs: null,
      source: "library",
      classifierId: "stub-pass-all",
      policyVersion: "pass-all",
      forceReanalyze: true,
      classify: async () => ({ labels: [{ id: "food", confidence: 1 }] }),
      decide: () => ({ verdict: "food", send: true }),
      analyze: async (item) => {
        analysed.push(item.id);
        return { kind: "meal", name: "rebuilt", kcal: 10, mealId: "meal-2", remotePhotoId: "remote-2" };
      },
      toLocalDate: () => "2026-11-26",
      clock: () => 0,
    });
    expect(analysed).toEqual(["done"]);
  });

  it("stops on a rate limit, remembers when to resume, and continues afterwards", async () => {
    const photos = [photo("a", 0), photo("b", 1), photo("c", 2)];
    const rows = new Map<string, PipelineRow>();
    const analysed: string[] = [];
    const first = await runPipeline({
      ...base(photos, rows),
      analyze: async (item) => {
        analysed.push(item.id);
        if (item.id === "a") return { kind: "rate_limited", retryAfterSeconds: 120 };
        return { kind: "meal", name: item.id, kcal: 10 };
      },
    });
    expect(analysed).toEqual(["a"]);
    expect(first.resumeAtMs).toBe(base(photos, rows).nowMs + 120_000);
    expect(rows.get("a")?.aiState).toBe("queued");
    expect(rows.get("b")?.aiState).toBe("queued");

    analysed.length = 0;
    const held = await runPipeline({
      ...base(photos, rows),
      nowMs: first.resumeAtMs! - 1,
      resumeAtMs: first.resumeAtMs,
      analyze: async () => {
        analysed.push("nope");
        return { kind: "meal", name: "nope", kcal: 1 };
      },
    });
    expect(analysed).toEqual([]);
    expect(held.counts.waiting).toBe(3);

    const resumed = await runPipeline({
      ...base(photos, rows),
      nowMs: first.resumeAtMs!,
      resumeAtMs: first.resumeAtMs,
      analyze: async (item) => {
        analysed.push(item.id);
        return { kind: "meal", name: item.id, kcal: 10, mealId: item.id };
      },
    });
    expect(analysed).toEqual(["a", "b", "c"]);
    expect(resumed.counts.waiting).toBe(0);
    expect(resumed.resumeAtMs).toBeNull();
  });

  it("keeps going when one photo cannot be read or analysed", async () => {
    const photos = [photo("bad-read", 0), photo("bad-send", 1), photo("ok", 2)];
    const rows = new Map<string, PipelineRow>();
    const result = await runPipeline({
      ...base(photos, rows),
      classify: async (item) => {
        if (item.id === "bad-read") throw new Error("unreadable");
        return { labels: [{ id: "food", confidence: 1 }] };
      },
      analyze: async (item) => {
        if (item.id === "bad-send") throw new Error("upstream");
        return { kind: "meal", name: "Ok", kcal: 80, mealId: "ok" };
      },
    });
    expect(rows.get("bad-read")?.aiState).toBe("error");
    expect(rows.get("bad-read")?.verdict).toBe("unreadable");
    expect(rows.get("bad-send")?.aiState).toBe("error");
    expect(rows.get("ok")?.aiState).toBe("meal");
    expect(result.counts.meals).toBe(1);
    expect(result.counts.errors).toBe(2);
    expect(isFinalAudit(rows.get("ok")!)).toBe(true);
    expect(isFinalAudit(rows.get("bad-send")!)).toBe(false);
  });

  it("retries an unreadable photo and still logs the next one", async () => {
    const photos = [photo("bad", 0), photo("ok", 1)];
    const rows = new Map<string, PipelineRow>();
    const analysed: string[] = [];
    await runPipeline({
      ...base(photos, rows),
      analyze: async (item) => {
        analysed.push(item.id);
        if (item.id === "bad") return { kind: "error", message: "Could not read the photo" };
        return { kind: "meal", name: "Yogurt", kcal: 200, mealId: "ok" };
      },
    });
    expect(analysed).toEqual(["bad", "ok"]);
    expect(rows.get("bad")?.aiState).toBe("error");
    expect(rows.get("ok")?.aiState).toBe("meal");

    analysed.length = 0;
    await runPipeline({
      ...base(photos, rows),
      analyze: async (item) => {
        analysed.push(item.id);
        return { kind: "meal", name: item.id, kcal: 10, mealId: item.id };
      },
    });
    expect(analysed).toEqual(["bad"]);
    expect(rows.get("ok")?.aiState).toBe("meal");
  });

  it("a simulated background pass respects the time budget and leaves the rest queued", async () => {
    const photos = [photo("one", 0), photo("two", 1), photo("three", 2)];
    const rows = new Map<string, PipelineRow>();
    let ticks = 0;
    const analysed: string[] = [];
    const result = await runPipeline({
      ...base(photos, rows),
      budgetMs: 3,
      clock: () => {
        ticks += 1;
        return ticks;
      },
      analyze: async (item) => {
        analysed.push(item.id);
        return { kind: "meal", name: item.id, kcal: 1 };
      },
    });
    expect(result.stoppedForBudget).toBe(true);
    expect(analysed.length).toBeLessThan(3);
    expect(result.counts.waiting).toBeGreaterThan(0);
  });

  it("re-evaluates previously not_relevant photos when policyVersion changes without re-classifying", async () => {
    const takeout = photo("takeout", 0);
    const screenshot = photo("shot", 1, true);
    const oldTakeoutRow: PipelineRow = {
      id: takeout.id,
      capturedAtMs: takeout.capturedAtMs,
      captureDate: "2026-11-29",
      source: "library",
      verdict: "not_relevant",
      labels: [
        { id: "container", confidence: 0.77 },
        { id: "carton", confidence: 0.77 },
        { id: "tableware", confidence: 0.75 },
        { id: "utensil", confidence: 0.75 },
        { id: "cup", confidence: 0.75 },
        { id: "table", confidence: 0.55 },
      ],
      classifierId: "apple-vision",
      policyVersion: "2026-11-26",
      classifiedAt: "2026-11-29T23:53:24.620Z",
      aiState: "not_sent",
      classification: null,
      confidence: null,
      estimate: null,
      remotePhotoId: null,
      mealId: null,
      error: null,
    };
    const oldShotRow: PipelineRow = {
      ...oldTakeoutRow,
      id: screenshot.id,
      capturedAtMs: screenshot.capturedAtMs,
      verdict: "screenshot",
      labels: [],
    };
    const rows = new Map<string, PipelineRow>([
      [takeout.id, oldTakeoutRow],
      [screenshot.id, oldShotRow],
    ]);
    const classified: string[] = [];
    const analysed: string[] = [];
    const result = await runPipeline({
      ...base([takeout, screenshot], rows),
      policyVersion: "2026-11-29",
      classify: async (item) => {
        classified.push(item.id);
        return { labels: [] };
      },
      decide: (labels) => ({
        verdict: labels.some((l) => l.id === "tableware") ? "food" : "not_relevant",
        send: labels.some((l) => l.id === "tableware"),
      }),
      analyze: async (item) => {
        analysed.push(item.id);
        return { kind: "meal", name: "Fried Chicken & Boba", kcal: 780, mealId: "m-takeout" };
      },
    });
    expect(classified).toEqual([]);
    expect(analysed).toEqual(["takeout"]);
    expect(rows.get("takeout")?.aiState).toBe("meal");
    expect(rows.get("takeout")?.policyVersion).toBe("2026-11-29");
    expect(rows.get("shot")?.aiState).toBe("not_sent");
    expect(result.counts.meals).toBe(1);
  });

  it("estimates photos inside one hour together and keeps a later photo separate", async () => {
    const noon = Date.UTC(2026, 10, 26, 19);
    const eye = { id: "eye", capturedAtMs: noon, screenshot: false };
    const overhead = { id: "overhead", capturedAtMs: noon + 10 * 60 * 1000, screenshot: false };
    const snack = { id: "snack", capturedAtMs: noon + 90 * 60 * 1000, screenshot: false };
    const rows = new Map<string, PipelineRow>();
    const clusters: string[][] = [];
    const singles: string[] = [];
    const result = await runPipeline({
      ...base([snack, eye, overhead], rows),
      analyze: async (item) => {
        singles.push(item.id);
        return { kind: "meal", name: item.id, kcal: 180, mealId: `m-${item.id}` };
      },
      analyzeCluster: async (items) => {
        clusters.push(items.map((item) => item.photo.id));
        return {
          kind: "done",
          outcomes: items.map((item) => ({
            kind: "meal" as const,
            name: "Izakaya dinner",
            kcal: 900,
            mealId: "meal-izakaya",
            remotePhotoId: `p-${item.photo.id}`,
          })),
        };
      },
    });
    expect(singles).toEqual(["snack"]);
    expect(clusters).toEqual([["eye", "overhead"]]);
    expect(result.counts.meals).toBe(2);
    expect(rows.get("eye")?.mealId).toBe("meal-izakaya");
    expect(rows.get("overhead")?.mealId).toBe("meal-izakaya");
    expect(rows.get("eye")?.aiState).toBe("meal");
    expect(rows.get("snack")?.mealId).toBe("m-snack");
  });

  it("chains photos that stay within an hour of the previous one and splits a longer gap", async () => {
    const start = Date.UTC(2026, 10, 26, 12);
    const chain = ["a", "b", "c"].map((id, index) => ({
      id,
      capturedAtMs: start + index * 50 * 60 * 1000,
      screenshot: false,
    }));
    const split = [
      { id: "early", capturedAtMs: start, screenshot: false },
      { id: "middle", capturedAtMs: start + 59 * 60 * 1000, screenshot: false },
      { id: "later", capturedAtMs: start + 130 * 60 * 1000, screenshot: false },
    ];
    const chained: string[][] = [];
    await runPipeline({
      ...base(chain, new Map()),
      analyzeCluster: async (items) => {
        chained.push(items.map((item) => item.photo.id));
        return { kind: "done", outcomes: items.map(() => ({ kind: "meal" as const, name: "Dinner", kcal: 1, mealId: "one" })) };
      },
    });
    expect(chained).toEqual([["a", "b", "c"]]);

    const singles: string[] = [];
    const clusters: string[][] = [];
    await runPipeline({
      ...base(split, new Map()),
      analyze: async (item) => {
        singles.push(item.id);
        return { kind: "meal", name: item.id, kcal: 1, mealId: `m-${item.id}` };
      },
      analyzeCluster: async (items) => {
        clusters.push(items.map((item) => item.photo.id));
        return { kind: "done", outcomes: items.map(() => ({ kind: "meal" as const, name: "Dinner", kcal: 1, mealId: "pair" })) };
      },
    });
    expect(singles).toEqual(["later"]);
    expect(clusters).toEqual([["early", "middle"]]);
  });

  it("does not group photos across a local date boundary", async () => {
    const late = Date.UTC(2026, 10, 27, 7, 20);
    const early = Date.UTC(2026, 10, 27, 7, 50);
    const clusters: string[][] = [];
    const singles: string[] = [];
    await runPipeline({
      ...base(
        [
          { id: "before", capturedAtMs: late, screenshot: false },
          { id: "after", capturedAtMs: early, screenshot: false },
        ],
        new Map(),
      ),
      toLocalDate: (ms) => (ms < Date.UTC(2026, 10, 27, 7, 30) ? "2026-11-26" : "2026-11-27"),
      analyze: async (item) => {
        singles.push(item.id);
        return { kind: "meal", name: item.id, kcal: 1, mealId: `m-${item.id}` };
      },
      analyzeCluster: async (items) => {
        clusters.push(items.map((item) => item.photo.id));
        return { kind: "done", outcomes: [] };
      },
    });
    expect(clusters).toEqual([]);
    expect(singles).toEqual(["after", "before"]);
  });
});

function donePhoto(row: PipelineRow): PipelinePhoto {
  return { id: row.id, capturedAtMs: row.capturedAtMs, screenshot: false };
}

function base(discovered: PipelinePhoto[], rows: Map<string, PipelineRow>) {
  return {
    discovered,
    rows,
    nowMs: Date.UTC(2026, 10, 26, 18),
    budgetMs: Infinity,
    resumeAtMs: null as number | null,
    source: "library" as const,
    classifierId: "stub-pass-all",
    policyVersion: "pass-all",
    classify: async () => ({ labels: [{ id: "food", confidence: 1 }] }),
    decide: () => ({ verdict: "food" as const, send: true }),
    analyze: async (): Promise<AnalyzeOutcome> => ({ kind: "meal", name: "Meal", kcal: 1 }),
    toLocalDate: () => "2026-11-26",
    clock: () => 0,
  };
}
