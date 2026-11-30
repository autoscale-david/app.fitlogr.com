import { describe, expect, it } from "vitest";
import type { AuditEntry, DayWorkout } from "./engine/auditQuery";
import {
  buildDayDebugData,
  buildEventDebugData,
  buildGlobalDebugData,
  formatDebugDayCounts,
  formatDebugJson,
  formatReportSummary,
  formatStoredError,
  isDebugLogDay,
  linkedWorkoutForEvent,
  parseOptionalNumber,
} from "./debugCopy";
import type { PhotoErrorReport } from "./photos/errorReports";

describe("debug day counts", () => {
  it("uses singular and plural without dropping a zero", () => {
    expect(formatDebugDayCounts({ photos: 1, meals: 1, workouts: 1 })).toBe("1 photo, 1 meal, 1 workout");
    expect(formatDebugDayCounts({ photos: 5, meals: 2, workouts: 3 })).toBe("5 photos, 2 meals, 3 workouts");
    expect(formatDebugDayCounts({ photos: 0, meals: 2, workouts: 0 })).toBe("0 photos, 2 meals, 0 workouts");
  });

  it("keeps a day that has a photo, a meal, or a workout", () => {
    expect(isDebugLogDay({ photos: 0, meals: 0, workouts: 0 })).toBe(false);
    expect(isDebugLogDay({ photos: 0, meals: 1, workouts: 0 })).toBe(true);
    expect(isDebugLogDay({ photos: 0, meals: 0, workouts: 2 })).toBe(true);
    expect(isDebugLogDay({ photos: 4, meals: 0, workouts: 0 })).toBe(true);
  });
});

describe("formatStoredError", () => {
  it("shows Something went wrong once", () => {
    expect(formatStoredError("Something went wrong")).toBe("Something went wrong");
    expect(formatStoredError("Something went wrong: Something went wrong")).toBe("Something went wrong");
    expect(formatStoredError("Something went wrong. Something went wrong")).toBe("Something went wrong");
    expect(formatStoredError("Something went wrong: Photo upload failed. Something went wrong")).toBe(
      "Something went wrong: Photo upload failed.",
    );
    expect(formatStoredError("The photo could not be sent.")).toBe("The photo could not be sent.");
    expect(formatStoredError("  ")).toBeNull();
    expect(formatStoredError(null)).toBeNull();
  });
});

describe("report summary and copy payloads", () => {
  const report: PhotoErrorReport = {
    id: "11111111-1111-4111-8111-111111111111",
    localAssetId: "ph://bar/L0/001",
    remotePhotoId: null,
    captureDate: "2026-11-29",
    expectedCategory: "meal",
    expectedLabel: "protein bar",
    expectedCaloriesKcal: 210,
    expectedProteinG: 20,
    expectedCarbsG: 24,
    expectedFatG: 8,
    createdAt: "2026-11-30T07:30:00.000Z",
  };

  it("formats the saved report and leaves blank numbers out", () => {
    expect(formatReportSummary(report)).toBe("Meal · protein bar · 210 kcal · 20 P | 24 C | 8 F");
    expect(
      formatReportSummary({
        ...report,
        expectedCategory: "none",
        expectedLabel: "",
        expectedCaloriesKcal: null,
        expectedProteinG: null,
        expectedCarbsG: null,
        expectedFatG: null,
      }),
    ).toBe("None");
    expect(parseOptionalNumber("", 20000)).toBeNull();
    expect(parseOptionalNumber("210", 20000)).toBe(210);
    expect(parseOptionalNumber("nope", 20000)).toBe("invalid");
  });

  it("keeps the local calendar date and includes the report in event, day, and global copies", () => {
    const row = entry();
    const workout: DayWorkout = {
      id: "workout-1",
      name: "Run",
      kcal: 420,
      minutes: 32,
      startTime: "2026-11-30T07:00:00.000Z",
    };
    const event = buildEventDebugData({ row, mealName: "Protein bar", workout, reports: [report] });
    expect(event).toMatchObject({
      captureDate: "2026-11-29",
      error: "Something went wrong",
      errorRaw: "Something went wrong: Something went wrong",
      reports: [expect.objectContaining({ captureDate: "2026-11-29", summary: "Meal · protein bar · 210 kcal · 20 P | 24 C | 8 F" })],
    });
    const day = buildDayDebugData({
      date: "2026-11-29",
      counts: { photos: 1, meals: 1, workouts: 1 },
      health: {
        steps: 1000,
        activeKcal: 420,
        restingKcal: null,
        avgHr: null,
        weightKg: null,
        meals: [{ id: "meal-1", name: "Protein bar", kcal: 210, eatenAt: row.capturedAt ?? "" }],
        workouts: [workout],
      },
      events: [{ row, mealName: "Protein bar", workout, reports: [report] }],
    });
    expect(day).toMatchObject({ date: "2026-11-29", summary: "1 photo, 1 meal, 1 workout" });
    const global = buildGlobalDebugData({
      exportedAt: "2026-11-30T08:00:00.000Z",
      diagnostics: null,
      days: [
        { date: "2026-11-29", photos: 1, meals: 1, workouts: 1, food: 1, steps: null, activeKcal: null },
        { date: "2026-11-28", photos: 0, meals: 0, workouts: 0, food: 0, steps: 10, activeKcal: 1 },
      ],
      passes: [],
      entries: [],
      reports: [report],
    });
    const history = global.recentHistory as { days: { date: string }[]; reports: { captureDate: string }[] };
    expect(history.days.map((item) => item.date)).toEqual(["2026-11-29"]);
    expect(history.reports[0]?.captureDate).toBe("2026-11-29");
    expect(formatDebugJson(global)).toContain("fitlogr debug data");
    expect(linkedWorkoutForEvent(row.capturedAt, [workout])?.id).toBe("workout-1");
    expect(linkedWorkoutForEvent(row.capturedAt, [{ ...workout, startTime: "2026-11-30T04:00:00.000Z" }])).toBeNull();
  });
});

function entry(): AuditEntry {
  return {
    id: "ph://bar/L0/001",
    capturedAt: "2026-11-30T07:30:00.000Z",
    captureDate: "2026-11-29",
    photoSource: "library",
    uri: "ph://bar/L0/001",
    verdict: "food",
    labels: [{ id: "snack", confidence: 0.8 }],
    aiState: "error",
    classification: null,
    confidence: null,
    estimate: null,
    remotePhotoId: null,
    mealId: null,
    thumbUri: null,
    error: "Something went wrong: Something went wrong",
    classifiedAt: null,
    aiAt: null,
  };
}
