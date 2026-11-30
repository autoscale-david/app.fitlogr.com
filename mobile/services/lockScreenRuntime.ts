import type { LockScreenSummaryState } from "@fitlogr/shared";
import { buildLockScreenSummary, effectiveSnapshot } from "@fitlogr/shared";
import LockScreenSummary, { type LockScreenSummaryNative } from "../modules/lock-screen-summary";
import { Platform } from "react-native";
import { localDateISO } from "./dates";
import { loadDay, openFitlogrDatabase, readGoals, readSetting, writeSetting } from "./db";
import { isExpoGo } from "./expoGo";
import {
  LOCK_SCREEN_SUMMARY_KEY,
  lockScreenStatusMessage,
  planLockScreenSync,
  type LockScreenPhase,
} from "./lockScreenSummary";

export interface LockScreenSyncReport {
  phase: LockScreenPhase;
  enabled: boolean;
  message: string;
}

const KNOWN_PHASES = new Set<LockScreenPhase>([
  "idle",
  "apply",
  "started",
  "updated",
  "needs_foreground",
  "ended",
  "disabled",
  "unsupported",
  "unavailable",
  "error",
]);

function nativeModule(): LockScreenSummaryNative | null {
  try {
    return LockScreenSummary ?? null;
  } catch {
    return null;
  }
}

function phoneOs(): "ios" | "android" | "other" {
  if (Platform.OS === "ios") return "ios";
  if (Platform.OS === "android") return "android";
  return "other";
}

function safeExpoGo(): boolean {
  try {
    return isExpoGo();
  } catch {
    return false;
  }
}

function normalizePhase(raw: string): LockScreenPhase {
  return KNOWN_PHASES.has(raw as LockScreenPhase) ? (raw as LockScreenPhase) : "error";
}

async function nativeContext(native: LockScreenSummaryNative | null): Promise<{
  nativePresent: boolean;
  supported: boolean;
  activitiesEnabled: boolean;
}> {
  if (!native) return { nativePresent: false, supported: false, activitiesEnabled: false };
  try {
    const supported = native.isSupported();
    const activitiesEnabled = supported ? await native.areActivitiesEnabled() : false;
    return { nativePresent: true, supported, activitiesEnabled };
  } catch {
    return { nativePresent: true, supported: false, activitiesEnabled: false };
  }
}

async function loadState(now: Date): Promise<LockScreenSummaryState | null> {
  const db = await openFitlogrDatabase();
  const goals = await readGoals(db);
  if (!goals) return null;
  const today = localDateISO(now);
  const day = await loadDay(db, today);
  const snapshot = effectiveSnapshot(goals.plan, today, today, day.planSnapshot);
  return buildLockScreenSummary({
    dateISO: today,
    snapshot,
    eatenKcal: day.eatenKcal,
    burnedKcal: day.activeBurnedKcal,
    proteinG: day.proteinG,
    carbsG: day.carbsG,
    fatG: day.fatG,
    baseMacros: { proteinG: goals.proteinTarget, carbsG: goals.carbsTarget, fatG: goals.fatTarget },
    scaleMacrosWithPlan: goals.plan.scaleMacrosWithPlan,
  });
}

function messageFor(input: {
  nativePresent: boolean;
  supported: boolean;
  activitiesEnabled: boolean;
  enabled: boolean;
  phase: LockScreenPhase;
}): string {
  return lockScreenStatusMessage({
    os: phoneOs(),
    expoGo: safeExpoGo(),
    ...input,
  });
}

async function computeAndApply(now = new Date()): Promise<LockScreenSyncReport> {
  try {
    const native = nativeModule();
    const context = await nativeContext(native);
    const db = await openFitlogrDatabase();
    const enabled = (await readSetting(db, LOCK_SCREEN_SUMMARY_KEY)) === "1";
    const state = enabled ? await loadState(now) : null;
    const planned = planLockScreenSync({
      nativePresent: context.nativePresent,
      supported: context.supported,
      enabled,
      activitiesEnabled: context.activitiesEnabled,
      hasState: state != null,
    });
    let phase: LockScreenPhase = planned;
    if (native && (planned === "ended" || planned === "disabled")) {
      await native.endAll();
    } else if (native && planned === "apply" && state) {
      phase = normalizePhase(await native.startOrUpdate(state));
    }
    return { phase, enabled, message: messageFor({ ...context, enabled, phase }) };
  } catch {
    return { phase: "error", enabled: false, message: "The Lock Screen summary could not be updated." };
  }
}

let chain: Promise<void> = Promise.resolve();
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let debounceWaiters: Array<(report: LockScreenSyncReport) => void> = [];

function enqueue(now?: Date): Promise<LockScreenSyncReport> {
  const run = chain.then(() => computeAndApply(now), () => computeAndApply(now));
  chain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** Push today's summary, or end it when the preference is off. Bursts share one update. */
export function syncLockScreenSummaryFromDatabase(options?: { immediate?: boolean; now?: Date }): Promise<LockScreenSyncReport> {
  if (options?.immediate) {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    const waiters = debounceWaiters;
    debounceWaiters = [];
    const run = enqueue(options.now);
    void run.then((report) => {
      for (const resolve of waiters) resolve(report);
    });
    return run;
  }
  return new Promise((resolve) => {
    debounceWaiters.push(resolve);
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      const waiters = debounceWaiters;
      debounceWaiters = [];
      void enqueue(options?.now).then((report) => {
        for (const resolveWaiter of waiters) resolveWaiter(report);
      });
    }, 350);
  });
}

export async function setLockScreenSummaryEnabled(enabled: boolean): Promise<LockScreenSyncReport> {
  const db = await openFitlogrDatabase();
  await writeSetting(db, LOCK_SCREEN_SUMMARY_KEY, enabled ? "1" : "0");
  return syncLockScreenSummaryFromDatabase({ immediate: true });
}

export async function describeLockScreenSummary(): Promise<LockScreenSyncReport> {
  try {
    const native = nativeModule();
    const context = await nativeContext(native);
    const db = await openFitlogrDatabase();
    const enabled = (await readSetting(db, LOCK_SCREEN_SUMMARY_KEY)) === "1";
    const phase = planLockScreenSync({
      nativePresent: context.nativePresent,
      supported: context.supported,
      enabled,
      activitiesEnabled: context.activitiesEnabled,
      hasState: true,
    });
    const shown: LockScreenPhase = phase === "apply" ? "idle" : phase;
    return { phase: shown, enabled, message: messageFor({ ...context, enabled, phase: shown }) };
  } catch {
    return { phase: "error", enabled: false, message: "The Lock Screen summary could not be updated." };
  }
}
