import { AI_PHOTO_CONSENT_VERSION } from "@fitlogr/shared";
import { openFitlogrDatabase, readMode, readSetting } from "./db";
import { recordPass } from "./engine/activity";
import { publishAlerts } from "./engine/runPass";
import { APPLE_PHOTOS_DISABLED_KEY, runPhotoPipeline } from "./engine/photoPass";
import { isExpoGo } from "./expoGo";
import { libraryAccess, type LibraryAccess } from "./photos/library";
import { readSession } from "./session";
import { createRefreshCoordinator, QUICK_SCAN_DAYS, type RefreshReason } from "./refresh";

export interface PhotoScanSnapshot {
  active: boolean;
  message: string | null;
  access: LibraryAccess | null;
}

interface RefreshBindings {
  notifyChange: () => void;
  refreshStatus: (reason: RefreshReason) => Promise<void>;
  onPhotoScan?: (snapshot: PhotoScanSnapshot) => void;
}

let notifyImpl: () => void = () => {};
let statusImpl: (reason: RefreshReason) => Promise<void> = async () => {};
let photoScanImpl: (snapshot: PhotoScanSnapshot) => void = () => {};

/** Store hooks its reload and health/account sync here. Safe to call again. */
export function bindAutoRefresh(bindings: RefreshBindings): void {
  notifyImpl = bindings.notifyChange;
  statusImpl = bindings.refreshStatus;
  photoScanImpl = bindings.onPhotoScan ?? (() => {});
}

let chain: Promise<void> = Promise.resolve();

/** Lets the photo scan start if account sync is still waiting on the network. */
const STATUS_QUEUE_MS = 8_000;

function finishSoon(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(), ms);
    work.then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      () => {
        clearTimeout(timer);
        resolve();
      },
    );
  });
}

/** One database writer at a time so a status sync and a photo scan do not overlap. */
function enqueue<T>(work: () => Promise<T>): Promise<T> {
  const run = chain.then(work, work);
  chain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

const coordinator = createRefreshCoordinator({
  now: () => Date.now(),
  isExpoGo,
  photoAccess: async () => {
    try {
      return await libraryAccess(false);
    } catch {
      return "denied";
    }
  },
  scan: (reason) => enqueue(() => runQuickPhotoScan(reason)),
  refreshStatus: (reason) => enqueue(() => finishSoon(statusImpl(reason), STATUS_QUEUE_MS)),
  notifyChange: () => notifyImpl(),
});

export function onAppForeground(): Promise<unknown> {
  return coordinator.foreground();
}

export function onScreenFocus(): Promise<unknown> {
  return coordinator.focus();
}

export function onPullRefresh(): Promise<unknown> {
  return coordinator.pull();
}

async function runQuickPhotoScan(reason: RefreshReason): Promise<{ meals: number }> {
  const started = Date.now();
  const db = await openFitlogrDatabase();
  if ((await readMode(db)) !== "account" || !(await readSession()).refreshToken) return { meals: 0 };
  if ((await readSetting(db, "ai_photo_consent_version")) !== AI_PHOTO_CONSENT_VERSION) return { meals: 0 };
  if ((await readSetting(db, APPLE_PHOTOS_DISABLED_KEY)) === "1") return { meals: 0 };

  photoScanImpl({ active: true, message: "Checking new photos…", access: null });
  try {
    const result = await runPhotoPipeline(db, {
      calendarDays: QUICK_SCAN_DAYS,
      budgetMs: Number.POSITIVE_INFINITY,
      ask: false,
      trigger: `quick-${reason}`,
      onMeal: () => notifyImpl(),
      onProgress: (counts) => {
        photoScanImpl({
          active: true,
          message: `${counts.checked} photos checked · ${counts.meals} meals`,
          access: null,
        });
      },
    });
    photoScanImpl({ active: false, message: result.message || null, access: result.access });
    if (result.logged.length > 0) {
      notifyImpl();
      await publishAlerts(db, { reason: "foreground", active: true }, result).catch(() => undefined);
    }
    await recordPass(db, {
      reason: `quick-${reason}`,
      durationMs: Date.now() - started,
      counts: result.counts,
      error: null,
    }).catch(() => undefined);
    return { meals: result.counts.meals };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Quick photo scan failed";
    photoScanImpl({ active: false, message: null, access: null });
    await recordPass(db, {
      reason: `quick-${reason}`,
      durationMs: Date.now() - started,
      counts: null,
      error: message,
    }).catch(() => undefined);
    throw error;
  }
}
