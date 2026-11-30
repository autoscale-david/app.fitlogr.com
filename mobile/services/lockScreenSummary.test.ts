import { describe, expect, it } from "vitest";
import { LOCK_SCREEN_SUMMARY_KEY, lockScreenStatusMessage, msUntilNextLocalMidnight, planLockScreenSync } from "./lockScreenSummary";

const ready = {
  os: "ios" as const,
  expoGo: false,
  nativePresent: true,
  supported: true,
  activitiesEnabled: true,
  enabled: true,
  phase: "idle" as const,
};

describe("lock screen sync plan", () => {
  it("stores the preference under a stable key", () => {
    expect(LOCK_SCREEN_SUMMARY_KEY).toBe("lock_screen_summary");
  });

  it("ends the activity when the preference is off and starts only when everything is available", () => {
    expect(planLockScreenSync({ nativePresent: false, supported: true, enabled: true, activitiesEnabled: true, hasState: true })).toBe("unsupported");
    expect(planLockScreenSync({ nativePresent: true, supported: false, enabled: true, activitiesEnabled: true, hasState: true })).toBe("unsupported");
    expect(planLockScreenSync({ nativePresent: true, supported: true, enabled: false, activitiesEnabled: true, hasState: true })).toBe("ended");
    expect(planLockScreenSync({ nativePresent: true, supported: true, enabled: true, activitiesEnabled: false, hasState: true })).toBe("disabled");
    expect(planLockScreenSync({ nativePresent: true, supported: true, enabled: true, activitiesEnabled: true, hasState: false })).toBe("unavailable");
    expect(planLockScreenSync({ nativePresent: true, supported: true, enabled: true, activitiesEnabled: true, hasState: true })).toBe("apply");
  });

  it("explains Expo Go, Android, older iOS, and the iOS Settings switch without crashing", () => {
    expect(lockScreenStatusMessage({ ...ready, os: "android" })).toBe("Lock Screen Summary is available on iPhone.");
    expect(lockScreenStatusMessage({ ...ready, expoGo: true })).toBe("Live Activities need the fitlogr iPhone app, not Expo Go.");
    expect(lockScreenStatusMessage({ ...ready, nativePresent: false })).toBe("Needs the latest fitlogr iPhone app.");
    expect(lockScreenStatusMessage({ ...ready, supported: false, phase: "unsupported" })).toBe("Needs iOS 16.2 or later.");
    expect(lockScreenStatusMessage({ ...ready, activitiesEnabled: false, phase: "disabled" })).toBe("Live Activities are off in iOS Settings.");
    expect(lockScreenStatusMessage({ ...ready, enabled: false, phase: "ended" })).toBe("Off. Turn it on to show today's calories on the Lock Screen.");
    expect(lockScreenStatusMessage({ ...ready, phase: "needs_foreground" })).toBe("On. It will appear the next time fitlogr is open.");
    expect(lockScreenStatusMessage({ ...ready, phase: "unavailable" })).toBe("On. Today's summary will appear when the log is ready.");
    expect(lockScreenStatusMessage({ ...ready, phase: "error" })).toBe("The Lock Screen summary could not be updated.");
    expect(lockScreenStatusMessage({ ...ready, phase: "updated" })).toBe("On. Today's calories are on the Lock Screen.");
  });

  it("waits until the next local midnight and never schedules a zero delay", () => {
    const evening = new Date(2026, 10, 29, 18, 35, 0);
    const midnight = new Date(2026, 10, 30, 0, 0, 0);
    expect(msUntilNextLocalMidnight(evening)).toBe(midnight.getTime() - evening.getTime());
    expect(msUntilNextLocalMidnight(new Date(2026, 10, 30, 0, 0, 0, 400))).toBeGreaterThanOrEqual(1000);
  });
});
