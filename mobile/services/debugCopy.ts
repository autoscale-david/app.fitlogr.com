import type { PhotoErrorReportRequest } from "@fitlogr/shared";
import type { DebugEntry } from "./engine/debugLog";
import type { AuditDay, AuditEntry, DayHealth, DayWorkout } from "./engine/auditQuery";
import type { PassLogEntry } from "./engine/activity";
import type { FullRuntimeDiagnostics, RuntimeDiagnostics } from "./diagnostics";
import type { PhotoErrorReport } from "./photos/errorReports";

const PHRASE = "Something went wrong";
const LINK_WINDOW_MS = 60 * 60 * 1000;

export function formatCount(count: number, singular: string, plural = `${singular}s`): string {
  const amount = Number.isFinite(count) ? Math.max(0, Math.round(count)) : 0;
  return `${amount} ${amount === 1 ? singular : plural}`;
}

/** `5 photos, 2 meals, 3 workouts` — zeros stay so every day reads the same way. */
export function formatDebugDayCounts(day: Pick<AuditDay, "photos" | "meals" | "workouts">): string {
  return [formatCount(day.photos, "photo"), formatCount(day.meals, "meal"), formatCount(day.workouts, "workout")].join(", ");
}

export function isDebugLogDay(day: Pick<AuditDay, "photos" | "meals" | "workouts">): boolean {
  return day.photos > 0 || day.meals > 0 || day.workouts > 0;
}

/**
 * Shows `last_error` once. A stored value of "Something went wrong: Something went wrong"
 * is the same failure recorded twice, so the card shows the phrase a single time.
 */
export function formatStoredError(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text) return null;
  const parts = text.split(/something went wrong/i);
  if (parts.length < 3) return text;
  const detail: string[] = [];
  for (const part of parts) {
    const cleaned = part
      .replace(/^[\s:.;,\-–—]+/, "")
      .replace(/[\s:;\-–—]+$/g, "")
      .trim();
    if (!cleaned || /^something went wrong$/i.test(cleaned)) continue;
    if (detail.some((item) => item.toLowerCase() === cleaned.toLowerCase())) continue;
    detail.push(cleaned);
  }
  if (detail.length === 0) return PHRASE;
  return `${PHRASE}: ${detail.join(" ")}`;
}

export function sameStoredError(left: string | null | undefined, right: string | null | undefined): boolean {
  const a = formatStoredError(left);
  const b = formatStoredError(right);
  return a != null && a === b;
}

export function parseOptionalNumber(raw: string, max: number): number | null | "invalid" {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return "invalid";
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0 || value > max) return "invalid";
  return value;
}

export function formatReportSummary(
  report: Pick<PhotoErrorReport, "expectedCategory" | "expectedLabel" | "expectedCaloriesKcal" | "expectedProteinG" | "expectedCarbsG" | "expectedFatG">,
): string {
  const category = report.expectedCategory === "meal" ? "Meal" : report.expectedCategory === "workout" ? "Workout" : "None";
  const parts = [category];
  const label = report.expectedLabel.trim();
  if (label) parts.push(label);
  if (report.expectedCaloriesKcal != null) parts.push(`${trimNumber(report.expectedCaloriesKcal)} kcal`);
  const macros = formatExpectedMacros(report);
  if (macros) parts.push(macros);
  return parts.join(" · ");
}

export function formatExpectedMacros(
  report: Pick<PhotoErrorReport, "expectedProteinG" | "expectedCarbsG" | "expectedFatG">,
): string | null {
  const protein = report.expectedProteinG;
  const carbs = report.expectedCarbsG;
  const fat = report.expectedFatG;
  if (protein == null && carbs == null && fat == null) return null;
  const slot = (value: number | null) => (value == null ? "—" : trimNumber(value));
  return `${slot(protein)} P | ${slot(carbs)} C | ${slot(fat)} F`;
}

export function linkedWorkoutForEvent(capturedAt: string | null, workouts: readonly DayWorkout[]): DayWorkout | null {
  if (!capturedAt) return null;
  const at = Date.parse(capturedAt);
  if (!Number.isFinite(at)) return null;
  let best: { workout: DayWorkout; delta: number } | null = null;
  for (const workout of workouts) {
    const start = Date.parse(workout.startTime);
    if (!Number.isFinite(start)) continue;
    const delta = Math.abs(start - at);
    if (delta > LINK_WINDOW_MS) continue;
    if (!best || delta < best.delta) best = { workout, delta };
  }
  return best?.workout ?? null;
}

export function eventPhotoUrls(row: Pick<AuditEntry, "id" | "thumbUri" | "uri">): string[] {
  const urls: string[] = [];
  for (const value of [row.thumbUri, row.uri, row.id]) {
    if (!value || urls.includes(value)) continue;
    urls.push(value);
  }
  return urls;
}

export interface EventDebugInput {
  row: AuditEntry;
  mealName?: string | null;
  workout?: DayWorkout | null;
  reports?: readonly PhotoErrorReport[];
}

export function buildEventDebugData(input: EventDebugInput): Record<string, unknown> {
  const { row } = input;
  const cleaned = formatStoredError(row.error);
  const reports = [...(input.reports ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const workout = input.workout === undefined ? null : input.workout;
  return {
    kind: "fitlogr.debug.event",
    assetId: row.id,
    capturedAt: row.capturedAt,
    captureDate: row.captureDate,
    photo: {
      remotePhotoId: row.remotePhotoId,
      uri: row.uri,
      thumbUri: row.thumbUri,
      source: row.photoSource,
    },
    classifier: {
      verdict: row.verdict,
      labels: row.labels,
      classifiedAt: row.classifiedAt,
    },
    status: row.aiState,
    linked: {
      mealId: row.mealId,
      mealName: input.mealName ?? row.estimate?.name ?? null,
      workout: workout
        ? { id: workout.id, name: workout.name, kcal: workout.kcal, minutes: workout.minutes, startTime: workout.startTime }
        : null,
    },
    analysis: {
      classification: row.classification,
      confidence: row.confidence,
      analyzedAt: row.aiAt,
      estimate: row.estimate,
    },
    error: cleaned,
    ...(row.error && row.error !== cleaned ? { errorRaw: row.error } : {}),
    reports: reports.map(reportToCopy),
  };
}

export function buildDayDebugData(input: {
  date: string;
  counts: Pick<AuditDay, "photos" | "meals" | "workouts">;
  health: DayHealth | null;
  events: readonly EventDebugInput[];
}): Record<string, unknown> {
  return {
    kind: "fitlogr.debug.day",
    date: input.date,
    summary: formatDebugDayCounts(input.counts),
    counts: {
      photos: input.counts.photos,
      meals: input.counts.meals,
      workouts: input.counts.workouts,
    },
    health: input.health
      ? {
          steps: input.health.steps,
          activeKcal: input.health.activeKcal,
          restingKcal: input.health.restingKcal,
          avgHr: input.health.avgHr,
          weightKg: input.health.weightKg,
        }
      : null,
    meals: (input.health?.meals ?? []).map((meal) => ({
      id: meal.id,
      name: meal.name,
      kcal: meal.kcal,
      eatenAt: meal.eatenAt,
    })),
    workouts: (input.health?.workouts ?? []).map((workout) => ({
      id: workout.id,
      name: workout.name,
      kcal: workout.kcal,
      minutes: workout.minutes,
      startTime: workout.startTime,
    })),
    events: input.events.map((event) => buildEventDebugData(event)),
  };
}

export function buildGlobalDebugData(input: {
  exportedAt: string;
  diagnostics: FullRuntimeDiagnostics | RuntimeDiagnostics | null;
  days: readonly AuditDay[];
  passes: readonly PassLogEntry[];
  entries: readonly DebugEntry[];
  reports?: readonly PhotoErrorReport[];
}): Record<string, unknown> {
  const days = input.days.filter(isDebugLogDay);
  return {
    kind: "fitlogr.debug",
    exportedAt: input.exportedAt,
    runtime: input.diagnostics,
    recentHistory: {
      days: days.slice(0, 60).map((day) => ({
        date: day.date,
        photos: day.photos,
        meals: day.meals,
        workouts: day.workouts,
        summary: formatDebugDayCounts(day),
      })),
      passes: input.passes.slice(0, 30).map((pass) => ({
        ranAt: pass.ranAt,
        reason: pass.reason,
        durationMs: pass.durationMs,
        counts: pass.counts,
        error: pass.error,
      })),
      entries: input.entries.slice(0, 100).map((entry) => ({
        at: entry.at,
        area: entry.area,
        message: entry.message,
        detail: entry.detail,
      })),
      reports: (input.reports ?? []).slice(0, 100).map(reportToCopy),
    },
  };
}

export function formatDebugJson(value: unknown): string {
  return `fitlogr debug data\n${JSON.stringify(value, null, 2)}`;
}

function reportToCopy(report: PhotoErrorReport): Record<string, unknown> {
  return {
    id: report.id,
    localAssetId: report.localAssetId,
    remotePhotoId: report.remotePhotoId,
    captureDate: report.captureDate,
    expectedCategory: report.expectedCategory,
    expectedLabel: report.expectedLabel,
    expectedCaloriesKcal: report.expectedCaloriesKcal,
    expectedProteinG: report.expectedProteinG,
    expectedCarbsG: report.expectedCarbsG,
    expectedFatG: report.expectedFatG,
    createdAt: report.createdAt,
    summary: formatReportSummary(report),
  };
}

function trimNumber(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

export function reportRequestBody(report: PhotoErrorReport): PhotoErrorReportRequest {
  return {
    id: report.id,
    local_asset_id: report.localAssetId,
    photo_id: report.remotePhotoId,
    capture_date: report.captureDate,
    expected_category: report.expectedCategory,
    expected_label: report.expectedLabel,
    expected_calories_kcal: report.expectedCaloriesKcal,
    expected_protein_g: report.expectedProteinG,
    expected_carbs_g: report.expectedCarbsG,
    expected_fat_g: report.expectedFatG,
    created_at: report.createdAt,
  };
}
