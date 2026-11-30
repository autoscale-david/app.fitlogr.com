import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PULL_REFRESH_TIMEOUT_MS,
  QUICK_SCAN_COOLDOWN_MS,
  QUICK_SCAN_DAYS,
  createRefreshCoordinator,
  type PhotoAccess,
  type RefreshDeps,
  type RefreshReason,
  type RefreshResult,
} from "./refresh";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function harness(overrides: Partial<RefreshDeps> = {}) {
  let now = 1_700_000_000_000;
  const scan = vi.fn(async (_reason: RefreshReason) => ({ meals: 0 }));
  const refreshStatus = vi.fn(async (_reason: RefreshReason) => {});
  const notifyChange = vi.fn();
  const photoAccess = vi.fn(async (): Promise<PhotoAccess> => "full");
  const isExpoGo = vi.fn(() => false);
  const deps: RefreshDeps = {
    now: () => now,
    isExpoGo,
    photoAccess,
    scan,
    refreshStatus,
    notifyChange,
    ...overrides,
  };
  return {
    coord: createRefreshCoordinator(deps),
    scan,
    refreshStatus,
    notifyChange,
    photoAccess,
    isExpoGo,
    setNow: (value: number) => {
      now = value;
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("refresh coordinator constants", () => {
  it("keeps the quick-scan window, focus cooldown, and pull timeout in the requested ranges", () => {
    expect(QUICK_SCAN_DAYS).toBe(2);
    expect(QUICK_SCAN_COOLDOWN_MS).toBeGreaterThanOrEqual(8_000);
    expect(QUICK_SCAN_COOLDOWN_MS).toBeLessThanOrEqual(10_000);
    expect(PULL_REFRESH_TIMEOUT_MS).toBeGreaterThanOrEqual(12_000);
    expect(PULL_REFRESH_TIMEOUT_MS).toBeLessThanOrEqual(15_000);
  });
});

describe("refresh coordinator", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts a quick scan and status refresh when the app becomes active", async () => {
    const { coord, scan, refreshStatus, notifyChange, photoAccess } = harness();
    const ignored = await coord.onAppState("background");
    expect(ignored.status).toBe("ignored");
    expect(scan).not.toHaveBeenCalled();

    const result = await coord.onAppState("active");
    expect(result).toMatchObject({ status: "scanned", scanned: true, meals: 0 });
    expect(photoAccess).toHaveBeenCalledOnce();
    expect(scan).toHaveBeenCalledExactlyOnceWith("foreground");
    expect(refreshStatus).toHaveBeenCalledExactlyOnceWith("foreground");
    expect(notifyChange).toHaveBeenCalled();
  });

  it("does not touch photo permission or scan inside Expo Go", async () => {
    const { coord, scan, photoAccess, refreshStatus, notifyChange } = harness({ isExpoGo: () => true });
    const result = await coord.foreground();
    expect(result).toMatchObject({ status: "skipped", skip: "expo-go", scanned: false });
    expect(photoAccess).not.toHaveBeenCalled();
    expect(scan).not.toHaveBeenCalled();
    expect(refreshStatus).toHaveBeenCalledOnce();
    expect(notifyChange).toHaveBeenCalled();
  });

  it("skips the scan without prompting when photo access is missing", async () => {
    for (const access of ["denied", "undetermined"] as const) {
      const { coord, scan, refreshStatus } = harness({ photoAccess: async () => access });
      const result = await coord.foreground();
      expect(result).toMatchObject({ status: "skipped", skip: "permission" });
      expect(scan).not.toHaveBeenCalled();
      expect(refreshStatus).toHaveBeenCalledOnce();
    }
  });

  it("still scans when access is limited, because permission was already granted", async () => {
    const { coord, scan } = harness({ photoAccess: async () => "limited" });
    await coord.focus();
    expect(scan).toHaveBeenCalledOnce();
  });

  it("throttles focus scans until the cooldown after the last completed scan", async () => {
    const env = harness();
    env.scan.mockResolvedValue({ meals: 2 });
    const first = await env.coord.focus();
    expect(first).toMatchObject({ status: "scanned", meals: 2 });
    expect(env.refreshStatus).not.toHaveBeenCalled();

    env.advance(QUICK_SCAN_COOLDOWN_MS - 1);
    const skipped = await env.coord.focus();
    expect(skipped.status).toBe("cooldown");
    expect(env.scan).toHaveBeenCalledOnce();
    expect(env.notifyChange).toHaveBeenCalledOnce();

    env.advance(1);
    const again = await env.coord.focus();
    expect(again.status).toBe("scanned");
    expect(env.scan).toHaveBeenCalledTimes(2);
  });

  it("lets pull-to-refresh bypass the focus cooldown and refresh status", async () => {
    const env = harness();
    await env.coord.focus();
    env.scan.mockClear();
    env.refreshStatus.mockClear();
    env.notifyChange.mockClear();

    const pulled = await env.coord.pull();
    expect(pulled.status).toBe("scanned");
    expect(env.scan).toHaveBeenCalledExactlyOnceWith("pull");
    expect(env.refreshStatus).toHaveBeenCalledExactlyOnceWith("pull");
    expect(env.notifyChange).toHaveBeenCalled();
  });

  it("lets a foreground resume bypass the focus cooldown", async () => {
    const env = harness();
    await env.coord.focus();
    env.scan.mockClear();
    await env.coord.onAppState("inactive");
    expect(env.scan).not.toHaveBeenCalled();
    await env.coord.foreground();
    expect(env.scan).toHaveBeenCalledExactlyOnceWith("foreground");
  });

  it("coalesces overlapping focus, pull, and foreground into one scan", async () => {
    const gate = deferred<{ meals: number }>();
    const env = harness();
    env.scan.mockImplementation(() => gate.promise);
    const focus = env.coord.focus();
    expect(env.refreshStatus).not.toHaveBeenCalled();
    const pull = env.coord.pull();
    const foreground = env.coord.foreground();
    await vi.waitFor(() => expect(env.scan).toHaveBeenCalledOnce());
    expect(env.refreshStatus).toHaveBeenCalledOnce();

    gate.resolve({ meals: 3 });
    await expect(focus).resolves.toMatchObject({ status: "scanned", meals: 3 });
    await expect(pull).resolves.toMatchObject({ status: "scanned", meals: 3 });
    await expect(foreground).resolves.toMatchObject({ status: "scanned", meals: 3 });
    expect(env.scan).toHaveBeenCalledOnce();
    expect(env.refreshStatus).toHaveBeenCalledOnce();
  });

  it("starts a status refresh when a pull joins a focus scan that did not include one", async () => {
    const gate = deferred<{ meals: number }>();
    const env = harness();
    env.scan.mockImplementation(() => gate.promise);
    const focus = env.coord.focus();
    const pull = env.coord.pull();
    await vi.waitFor(() => expect(env.scan).toHaveBeenCalledOnce());
    expect(env.refreshStatus).toHaveBeenCalledExactlyOnceWith("pull");
    gate.resolve({ meals: 1 });
    await focus;
    await pull;
  });

  it("releases pull-to-refresh at the timeout while the scan continues and then notifies", async () => {
    const gate = deferred<{ meals: number }>();
    let fire = (): void => {};
    const env = harness({
      schedule: (callback, ms) => {
        expect(ms).toBe(PULL_REFRESH_TIMEOUT_MS);
        fire = callback;
        return () => {
          fire = () => {};
        };
      },
    });
    env.scan.mockImplementation(() => gate.promise);
    const pull = env.coord.pull();
    let settled: RefreshResult | null = null;
    const done = pull.then((result) => {
      settled = result;
    });
    await vi.waitFor(() => expect(env.scan).toHaveBeenCalledOnce());
    expect(settled).toBeNull();
    fire();
    await done;
    expect(settled).toMatchObject({ status: "timeout" });
    expect(env.notifyChange).not.toHaveBeenCalled();

    const joined = env.coord.focus();
    gate.resolve({ meals: 4 });
    await expect(joined).resolves.toMatchObject({ status: "scanned", meals: 4 });
    await vi.waitFor(() => expect(env.notifyChange).toHaveBeenCalled());
    expect(env.scan).toHaveBeenCalledOnce();
  });

  it("survives scan and status failures and can run again", async () => {
    const env = harness();
    env.scan.mockRejectedValueOnce(new Error("library locked"));
    env.refreshStatus.mockRejectedValueOnce(new Error("offline"));
    const failed = await env.coord.pull();
    expect(failed).toMatchObject({ status: "error", error: "library locked" });
    expect(env.notifyChange).toHaveBeenCalled();

    env.photoAccess.mockRejectedValueOnce(new Error("permission native error"));
    const skipped = await env.coord.pull();
    expect(skipped).toMatchObject({ status: "skipped", skip: "permission" });

    env.scan.mockResolvedValueOnce({ meals: 1 });
    const recovered = await env.coord.pull();
    expect(recovered).toMatchObject({ status: "scanned", meals: 1 });
  });

  it("does not treat a thrown photo-access check as a prompt or a crash", async () => {
    const env = harness({
      photoAccess: async () => {
        throw new Error("native module missing");
      },
    });
    await expect(env.coord.focus()).resolves.toMatchObject({ status: "skipped", skip: "permission" });
    expect(env.scan).not.toHaveBeenCalled();
  });
});
