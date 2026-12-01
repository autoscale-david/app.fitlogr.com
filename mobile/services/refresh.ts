/**
 * Schedules automatic quick photo scans and pull-to-refresh.
 * The phone UI wires real work in through {@link RefreshDeps}; tests use fakes.
 * A quick scan never asks for photo permission. Callers check access first.
 */

/** Recent local-calendar days read by an automatic scan. Does not change the saved history range. */
export const QUICK_SCAN_DAYS = 2;

/** Focus scans wait this long after the previous quick scan finishes. */
export const QUICK_SCAN_COOLDOWN_MS = 9_000;

/** Pull-to-refresh hides its spinner after this long. The scan keeps running. */
export const PULL_REFRESH_TIMEOUT_MS = 14_000;

export type RefreshReason = "foreground" | "focus" | "pull";

export type PhotoAccess = "full" | "limited" | "denied" | "undetermined";

export type RefreshStatus = "scanned" | "cooldown" | "skipped" | "timeout" | "error" | "ignored";

export interface RefreshResult {
  status: RefreshStatus;
  scanned: boolean;
  meals: number;
  skip?: "expo-go" | "permission";
  error?: string;
}

export interface RefreshDeps {
  now(): number;
  isExpoGo(): boolean;
  /** Current library access. Must not show a permission prompt. */
  photoAccess(): Promise<PhotoAccess>;
  /** Quick photo scan. Only called when access is already granted and this is not Expo Go. */
  scan(reason: RefreshReason): Promise<{ meals: number }>;
  /** Account and Apple Health status. Foreground resume and pull-to-refresh. */
  refreshStatus(reason: RefreshReason): Promise<void>;
  notifyChange(): void;
  /**
   * Arms the pull-to-refresh timeout. Returns a cancel function.
   * Tests pass a fake so they can fire the timeout without waiting.
   */
  schedule?: (callback: () => void, ms: number) => () => void;
}

export interface RefreshCoordinator {
  /** AppState changes. Only `"active"` starts a quick scan. */
  onAppState(state: string): Promise<RefreshResult>;
  foreground(): Promise<RefreshResult>;
  focus(): Promise<RefreshResult>;
  /** Bypasses the focus cooldown. Resolves by {@link PULL_REFRESH_TIMEOUT_MS} even if the scan is still running. */
  pull(): Promise<RefreshResult>;
}

const IDLE: RefreshResult = { status: "ignored", scanned: false, meals: 0 };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Refresh failed";
}

function defaultSchedule(callback: () => void, ms: number): () => void {
  const id = setTimeout(callback, ms);
  return () => clearTimeout(id);
}

function withTimeout(work: Promise<RefreshResult>, ms: number, schedule: RefreshDeps["schedule"]): Promise<RefreshResult> {
  const arm = schedule ?? defaultSchedule;
  return new Promise((resolve) => {
    let settled = false;
    const cancel = arm(() => {
      if (settled) return;
      settled = true;
      resolve({ status: "timeout", scanned: false, meals: 0 });
    }, ms);
    work.then(
      (result) => {
        if (settled) return;
        settled = true;
        cancel();
        resolve(result);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        cancel();
        resolve({ status: "error", scanned: false, meals: 0, error: messageOf(error) });
      },
    );
  });
}

export function createRefreshCoordinator(deps: RefreshDeps): RefreshCoordinator {
  let inflight: Promise<RefreshResult> | null = null;
  let lastCompletedAt: number | null = null;
  let statusStarted = false;

  async function safeStatus(reason: RefreshReason): Promise<void> {
    try {
      await deps.refreshStatus(reason);
    } catch {
      // Health or account sync can fail offline. The photo scan still finishes.
    }
  }

  async function safeScan(reason: RefreshReason): Promise<{ ok: true; meals: number } | { ok: false; error: string }> {
    try {
      const result = await deps.scan(reason);
      return { ok: true, meals: result.meals };
    } catch (error) {
      return { ok: false, error: messageOf(error) };
    }
  }

  async function runBody(reason: RefreshReason, withStatus: boolean): Promise<RefreshResult> {
    const statusTask = withStatus ? safeStatus(reason) : Promise.resolve();
    if (deps.isExpoGo()) {
      await statusTask;
      deps.notifyChange();
      return { status: "skipped", skip: "expo-go", scanned: false, meals: 0 };
    }
    let access: PhotoAccess = "denied";
    try {
      access = await deps.photoAccess();
    } catch {
      access = "denied";
    }
    if (access !== "full" && access !== "limited") {
      await statusTask;
      deps.notifyChange();
      return { status: "skipped", skip: "permission", scanned: false, meals: 0 };
    }
    const scanned = await safeScan(reason);
    await statusTask;
    deps.notifyChange();
    if (!scanned.ok) return { status: "error", scanned: false, meals: 0, error: scanned.error };
    return { status: "scanned", scanned: true, meals: scanned.meals };
  }

  async function execute(reason: RefreshReason, withStatus: boolean): Promise<RefreshResult> {
    try {
      return await runBody(reason, withStatus);
    } catch (error) {
      deps.notifyChange();
      return { status: "error", scanned: false, meals: 0, error: messageOf(error) };
    } finally {
      lastCompletedAt = deps.now();
    }
  }

  function begin(reason: RefreshReason, force: boolean): Promise<RefreshResult> {
    const wantsStatus = reason === "foreground" || reason === "pull";
    if (inflight) {
      if (wantsStatus && !statusStarted) {
        statusStarted = true;
        void safeStatus(reason).finally(() => deps.notifyChange());
      }
      return inflight;
    }
    if (!force && lastCompletedAt != null && deps.now() - lastCompletedAt < QUICK_SCAN_COOLDOWN_MS) {
      return Promise.resolve({ status: "cooldown", scanned: false, meals: 0 });
    }
    statusStarted = wantsStatus;
    const run = execute(reason, wantsStatus).finally(() => {
      inflight = null;
      statusStarted = false;
    });
    inflight = run;
    return run;
  }

  return {
    onAppState(state: string) {
      if (state !== "active") return Promise.resolve(IDLE);
      return begin("foreground", true);
    },
    foreground: () => begin("foreground", true),
    focus: () => begin("focus", false),
    pull: () => withTimeout(begin("pull", true), PULL_REFRESH_TIMEOUT_MS, deps.schedule),
  };
}

/**
 * Pull-to-refresh sequence shared by every screen.
 * The rescan (photos, Apple Health, server sync) finishes before `reload`,
 * so a screen can paint what that pass just wrote. Failures still reload.
 */
export async function performPullRefresh(deps: {
  notifyChange: () => void;
  pull: () => Promise<unknown>;
  reload?: () => void | Promise<void>;
}): Promise<void> {
  deps.notifyChange();
  await Promise.allSettled([deps.pull()]);
  await Promise.allSettled([Promise.resolve(deps.reload?.())]);
}
