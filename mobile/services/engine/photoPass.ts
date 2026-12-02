import type { SQLiteDatabase } from "expo-sqlite";
import { localDateISO, parseLocalDate, startOfLocalDay } from "../dates";
import { readRuntimeDiagnostics } from "../diagnostics";
import { isExpoGo } from "../expoGo";
import { readSetting, writeSetting } from "../db";
import { libraryAccess, prepareLibraryPhoto, walkLibraryPhotos, type LibraryAccess } from "../photos/library";
import { importPreparedCluster, importPreparedPhoto, scanLoggedMealLine, type ImportResult } from "../photos/upload";
import { loadAuditMap, saveAuditRow } from "./audit";
import { CLASSIFIER_POLICY_VERSION, decideLabels, getClassifier } from "./classifier";
import { runPipeline, type AnalyzeOutcome, type PipelineCounts, type PipelinePhoto, type PipelineResult } from "./pipeline";
import { debugLog } from "./debugLog";
import { copyMealThumb } from "./thumbs";

export const HISTORY_DAYS_KEY = "photo_history_days";
export const RESUME_AT_KEY = "photo_resume_at";
export const APPLE_PHOTOS_DISABLED_KEY = "apple_photos_disabled";
export const APPLE_PHOTOS_SYNCED_KEY = "apple_photos_synced_at";
export const DEFAULT_HISTORY_DAYS = 90;

export interface PhotoPassResult extends PipelineResult {
  access: LibraryAccess | null;
  message: string;
}

export async function runPhotoPipeline(
  db: SQLiteDatabase,
  options: {
    days?: number;
    /** Use a local-calendar window without changing the saved history range. */
    calendarDays?: number;
    budgetMs: number;
    ask: boolean;
    trigger?: string;
    signal?: AbortSignal;
    onProgress?: (counts: PipelineCounts) => void;
    onMeal?: () => void;
    /** Only photos whose local capture date is this `YYYY-MM-DD`. */
    onlyLocalDate?: string;
    /** Ignore a previous rate-limit watermark. */
    ignoreResume?: boolean;
    /** Send finished photos through analysis again. */
    forceReanalyze?: boolean;
  },
): Promise<PhotoPassResult> {
  const started = Date.now();
  const trigger = options.trigger ?? "scan";
  const classifier = getClassifier();
  const expoGo = isExpoGo();
  const empty: PipelineCounts = { checked: 0, lookLikeFood: 0, analysed: 0, waiting: 0, errors: 0, meals: 0 };
  const requestedDays = options.calendarDays ?? options.days ?? null;

  if ((await readSetting(db, APPLE_PHOTOS_DISABLED_KEY)) === "1") {
    await debugLog(db, {
      area: "scan",
      message: `Photo scan skipped (${trigger}): Apple Photos is disconnected in app settings.`,
      detail: { trigger, requestedDays },
    });
    return { counts: empty, resumeAtMs: null, logged: [], stoppedForBudget: false, access: null, message: "Apple Photos is disconnected." };
  }

  await debugLog(db, {
    area: "scan",
    message: `Photo scan started (${trigger})`,
    detail: {
      trigger,
      requestedDays,
      calendarWindow: options.calendarDays != null,
      ask: options.ask,
      expoGo,
      classifierId: classifier.id,
      classifierAvailable: classifier.available,
    },
  });

  if (!classifier.available) {
    const diag = readRuntimeDiagnostics();
    if (expoGo) {
      await debugLog(db, {
        area: "scan",
        message: `Photo scan skipped (${trigger}): running in Expo Go.`,
        detail: diag,
      });
      return { counts: empty, resumeAtMs: null, logged: [], stoppedForBudget: false, access: null, message: "Automatic photo scanning needs the fitlogr iPhone app." };
    }
    await debugLog(db, {
      area: "scan",
      message: `Photo scan skipped (${trigger}): native PhotoClassifier module is missing from this build.`,
      detail: diag,
    });
    return {
      counts: empty,
      resumeAtMs: null,
      logged: [],
      stoppedForBudget: false,
      access: null,
      message: "On-device photo classifier is missing from this build. Rebuild and install the iPhone app.",
    };
  }
  let access: LibraryAccess = "full";
  try {
    access = await libraryAccess(options.ask);
  } catch (error) {
    // A thrown permission check is not "this is Expo Go". The library walk is the real test.
    await debugLog(db, {
      area: "scan",
      message: "Photo permission check threw. Continuing the library walk.",
      detail: { trigger, error: error instanceof Error ? error.message : String(error) },
    });
  }
  if (access !== "full") {
    const message =
      access === "limited"
        ? "fitlogr only sees the photos you selected. Allow all photos so new meals are logged automatically."
        : "Photo library access is off. You can still add a meal photo.";
    await debugLog(db, {
      area: "scan",
      message: `Photo scan skipped (${trigger}): photo library access is ${access}.`,
      detail: { trigger, access, ask: options.ask },
    });
    return { counts: empty, resumeAtMs: null, logged: [], stoppedForBudget: false, access, message };
  }

  const days = options.calendarDays ?? (await historyDays(db, options.days));
  const onlyDate = options.onlyLocalDate && /^\d{4}-\d{2}-\d{2}$/.test(options.onlyLocalDate) ? options.onlyLocalDate : null;
  const since = onlyDate ? parseLocalDate(onlyDate).getTime() : startOfLocalDay(new Date(), Math.max(1, days) - 1);
  const sinceLocalDate = localDateISO(new Date(since));
  const discovered: PipelinePhoto[] = [];
  try {
    await walkLibraryPhotos({ since, signal: options.signal }, async (photo) => {
      if (!photo.captured) return true;
      discovered.push({ id: photo.id, capturedAtMs: photo.captured.getTime(), screenshot: photo.screenshot });
      return true;
    });
  } catch (error) {
    await debugLog(db, {
      area: "scan",
      message: "Library walk stopped early. Photos already found are still processed.",
      detail: { trigger, sinceLocalDate, error: error instanceof Error ? error.message : String(error), found: discovered.length },
    });
  }
  const scoped = onlyDate
    ? discovered.filter((photo) => localDateISO(new Date(photo.capturedAtMs)) === onlyDate)
    : discovered;
  const rows = await loadAuditMap(db, scoped.map((photo) => photo.id));
  const before = new Map([...rows].map(([id, row]) => [id, JSON.stringify(row)]));
  const resumeRaw = options.ignoreResume ? null : await readSetting(db, RESUME_AT_KEY);
  const resumeAtMs = resumeRaw ? Number(resumeRaw) : null;
  const thumbs = new Map<string, string>();
  const live: PipelineCounts = { checked: 0, lookLikeFood: 0, analysed: 0, waiting: 0, errors: 0, meals: 0 };
  const report = () => options.onProgress?.({ ...live });
  const result = await runPipeline({
    discovered: scoped,
    rows,
    forceReanalyze: options.forceReanalyze === true,
    nowMs: Date.now(),
    budgetMs: options.budgetMs,
    resumeAtMs: Number.isFinite(resumeAtMs) ? resumeAtMs : null,
    source: "library",
    classifierId: classifier.id,
    policyVersion: CLASSIFIER_POLICY_VERSION,
    classify: async (photo) => {
      live.checked += 1;
      report();
      return classifier.classifyAsset(photo.id);
    },
    decide: decideLabels,
    analyze: async (photo, row) => {
      const outcome = await analyzePhoto(db, photo, row, options.signal, thumbs, options.onMeal);
      if (outcome.kind === "meal") live.meals += 1;
      if (outcome.kind === "error") live.errors += 1;
      live.analysed += outcome.kind === "paused" || outcome.kind === "rate_limited" ? 0 : 1;
      report();
      return outcome;
    },
    analyzeCluster: async (items) => {
      if (options.signal?.aborted) return { kind: "paused" };
      const prepared = [];
      for (const item of items) {
        if (options.signal?.aborted) return { kind: "paused" };
        prepared.push({
          image: await prepareLibraryPhoto(item.photo.id),
          capturedAt: new Date(item.photo.capturedAtMs).toISOString(),
          localDate: item.row.captureDate || localDateISO(new Date(item.photo.capturedAtMs)),
          source: "device_library" as const,
          assetId: item.photo.id,
          onDeviceVerdict: item.row.verdict ?? undefined,
          onDeviceLabels: item.row.labels,
        });
      }
      const grouped = await importPreparedCluster(db, prepared);
      if (grouped.kind === "rate_limited") {
        return { kind: "rate_limited" as const, retryAfterSeconds: grouped.retryAfterSeconds, message: grouped.message };
      }
      if (grouped.kind === "consent") return { kind: "paused" as const, message: grouped.message };
      const byId = new Map(grouped.assets.map((asset) => [asset.assetId, asset.result]));
      const seenMeals = new Set<string>();
      const outcomes = [];
      for (const item of items) {
        const result = byId.get(item.photo.id);
        if (!result) break;
        const outcome = mapImport(result);
        if (outcome.kind === "meal" && outcome.mealId) {
          const image = prepared.find((photo) => photo.assetId === item.photo.id);
          if (image) {
            const thumb = await copyMealThumb(image.image.uri, outcome.mealId, result.thumbVariant);
            if (thumb) thumbs.set(item.photo.id, thumb);
          }
          if (!seenMeals.has(outcome.mealId)) {
            seenMeals.add(outcome.mealId);
            live.meals += 1;
          }
          options.onMeal?.();
        }
        if (outcome.kind === "error") live.errors += 1;
        if (outcome.kind !== "paused" && outcome.kind !== "rate_limited") live.analysed += 1;
        await debugLog(db, {
          area: "scan",
          message: scanDecision(result, item.row.captureDate),
          detail: { assetId: item.photo.id, kind: result.kind, localDate: item.row.captureDate, mealId: result.mealId ?? null },
        });
        outcomes.push(outcome);
        if (outcome.kind === "rate_limited" || outcome.kind === "paused") break;
      }
      report();
      return { kind: "done" as const, outcomes };
    },
    toLocalDate: (ms) => localDateISO(new Date(ms)),
  });
  for (const [id, row] of rows) {
    if (before.get(id) === JSON.stringify(row) && !thumbs.has(id)) continue;
    await saveAuditRow(db, row, thumbs.get(id) ?? null);
    if (row.aiState === "not_sent") {
      await debugLog(db, {
        area: "scan",
        message: `Kept on the phone (${row.verdict ?? "unchecked"}) for ${row.captureDate}. Not sent, so no meal.`,
        detail: { assetId: id },
      });
    }
  }
  if (result.resumeAtMs) await writeSetting(db, RESUME_AT_KEY, String(result.resumeAtMs));
  else await writeSetting(db, RESUME_AT_KEY, "");
  await writeSetting(db, APPLE_PHOTOS_SYNCED_KEY, new Date().toISOString());
  options.onProgress?.(result.counts);
  await debugLog(db, {
    area: "scan",
    message: `Photo scan finished (${trigger}, since ${sinceLocalDate}): ${scoped.length} found · ${pipelineMessage(result.counts)} · ${result.counts.meals} meals`,
    detail: {
      trigger,
      days,
      sinceLocalDate,
      discovered: scoped.length,
      counts: result.counts,
      stoppedForBudget: result.stoppedForBudget,
      resumeAtMs: result.resumeAtMs,
      durationMs: Date.now() - started,
    },
  });
  return { ...result, access, message: pipelineMessage(result.counts) };
}

export function pipelineMessage(counts: PipelineCounts): string {
  return `${group(counts.checked)} photos checked · ${group(counts.lookLikeFood)} look like food · ${group(counts.analysed)} analysed · ${group(counts.waiting)} waiting`;
}

async function historyDays(db: SQLiteDatabase, override?: number): Promise<number> {
  if (override !== undefined) {
    const days = clampDays(override);
    await writeSetting(db, HISTORY_DAYS_KEY, String(days));
    return days;
  }
  const stored = Number(await readSetting(db, HISTORY_DAYS_KEY));
  return clampDays(Number.isFinite(stored) && stored > 0 ? stored : DEFAULT_HISTORY_DAYS);
}

function clampDays(days: number): number {
  return Math.min(365, Math.max(1, Math.round(days)));
}

function group(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

async function analyzePhoto(
  db: SQLiteDatabase,
  photo: { id: string; capturedAtMs: number },
  row: { captureDate: string; verdict: string | null; labels: { id: string; confidence: number }[] },
  signal: AbortSignal | undefined,
  thumbs: Map<string, string>,
  onMeal?: () => void,
): Promise<AnalyzeOutcome> {
  if (signal?.aborted) return { kind: "paused" };
  const prepared = await prepareLibraryPhoto(photo.id);
  const result = await importPreparedPhoto(db, prepared, {
    capturedAt: new Date(photo.capturedAtMs).toISOString(),
    localDate: row.captureDate || localDateISO(new Date(photo.capturedAtMs)),
    source: "device_library",
    assetId: photo.id,
    onDeviceVerdict: row.verdict ?? undefined,
    onDeviceLabels: row.labels,
  });
  if (result.kind === "meal" && result.mealId) {
    const thumb = await copyMealThumb(prepared.uri, result.mealId, result.thumbVariant);
    if (thumb) thumbs.set(photo.id, thumb);
    onMeal?.();
  }
  await debugLog(db, {
    area: "scan",
    message: scanDecision(result, row.captureDate),
    detail: { assetId: photo.id, kind: result.kind, localDate: row.captureDate, mealId: result.mealId ?? null },
  });
  return mapImport(result);
}

function scanDecision(result: ImportResult, localDate: string): string {
  if (result.kind === "meal") return scanLoggedMealLine(result, localDate);
  if (result.kind === "offline") return `Scan left the photo pending. ${result.message}`;
  if (result.kind === "not_meal") return `Scan did not add a meal on ${localDate}. ${result.message}`;
  return `Scan result ${result.kind} on ${localDate}. ${result.message}`;
}

function mapImport(result: ImportResult): AnalyzeOutcome {
  if (result.kind === "rate_limited") return { kind: "rate_limited", retryAfterSeconds: result.retryAfterSeconds, message: result.message };
  // One photo's failed send must not drop the rest of the day. It stays an error and is retried next pass.
  if (result.kind === "offline") return { kind: "error", message: result.message };
  if (result.kind === "consent") return { kind: "paused", message: result.message };
  if (result.kind === "error") return { kind: "error", message: result.message };
  if (result.kind === "duplicate") {
    return {
      kind: "duplicate",
      message: result.message,
      mealId: result.mealId,
      remotePhotoId: result.remotePhotoId,
      classification: result.classification,
      estimate: result.estimate,
      confidence: result.confidence,
    };
  }
  if (result.kind === "skipped") {
    return {
      kind: "excluded",
      message: result.message,
      remotePhotoId: result.remotePhotoId,
      classification: result.classification,
      estimate: result.estimate,
      confidence: result.confidence,
    };
  }
  if (result.classification === "workout") {
    return { kind: "workout", remotePhotoId: result.remotePhotoId, classification: "workout", confidence: result.confidence, estimate: result.estimate, message: result.message };
  }
  if (result.kind === "not_meal") {
    return { kind: "ignore", remotePhotoId: result.remotePhotoId, classification: result.classification ?? "ignore", confidence: result.confidence, estimate: result.estimate, message: result.message };
  }
  return {
    kind: "meal",
    name: result.name,
    kcal: result.kcal,
    mealId: result.mealId,
    remotePhotoId: result.remotePhotoId,
    classification: "meal",
    confidence: result.confidence,
    estimate: result.estimate,
    message: result.message,
  };
}
