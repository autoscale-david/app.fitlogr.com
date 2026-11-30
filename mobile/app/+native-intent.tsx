import { redirectLockScreenPath } from "../services/lockScreenLink";

/** Lock Screen and Dynamic Island taps open today's Log tab, even from another tab or day. */
export function redirectSystemPath(event: { path: string; initial: boolean }): string {
  try {
    return redirectLockScreenPath(event.path);
  } catch {
    return event.path;
  }
}
