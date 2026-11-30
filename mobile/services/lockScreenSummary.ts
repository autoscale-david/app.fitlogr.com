export const LOCK_SCREEN_SUMMARY_KEY = "lock_screen_summary";

export type LockScreenPhase =
  | "idle"
  | "apply"
  | "started"
  | "updated"
  | "needs_foreground"
  | "ended"
  | "disabled"
  | "unsupported"
  | "unavailable"
  | "error";

export function planLockScreenSync(input: {
  nativePresent: boolean;
  supported: boolean;
  enabled: boolean;
  activitiesEnabled: boolean;
  hasState: boolean;
}): "unsupported" | "ended" | "disabled" | "unavailable" | "apply" {
  if (!input.nativePresent || !input.supported) return "unsupported";
  if (!input.enabled) return "ended";
  if (!input.activitiesEnabled) return "disabled";
  if (!input.hasState) return "unavailable";
  return "apply";
}

export function lockScreenStatusMessage(input: {
  os: "ios" | "android" | "other";
  expoGo: boolean;
  nativePresent: boolean;
  supported: boolean;
  activitiesEnabled: boolean;
  enabled: boolean;
  phase: LockScreenPhase;
}): string {
  if (input.os !== "ios") return "Lock Screen Summary is available on iPhone.";
  if (input.expoGo) return "Live Activities need the fitlogr iPhone app, not Expo Go.";
  if (!input.nativePresent) return "Needs the latest fitlogr iPhone app.";
  if (!input.supported || input.phase === "unsupported") return "Needs iOS 16.2 or later.";
  if (!input.activitiesEnabled || input.phase === "disabled") return "Live Activities are off in iOS Settings.";
  if (!input.enabled || input.phase === "ended") return "Off. Turn it on to show today's calories on the Lock Screen.";
  if (input.phase === "needs_foreground") return "On. It will appear the next time fitlogr is open.";
  if (input.phase === "unavailable") return "On. Today's summary will appear when the log is ready.";
  if (input.phase === "error") return "The Lock Screen summary could not be updated.";
  return "On. Today's calories are on the Lock Screen.";
}

/** Milliseconds until the next local midnight. At least one second, so a timer cannot spin. */
export function msUntilNextLocalMidnight(now = new Date()): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return Math.max(1000, next.getTime() - now.getTime());
}
