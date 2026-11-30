import { localDateISO } from "./dates";

export const LOCK_SCREEN_URL = "fitlogr://today";

/** True for the Live Activity tap URL and the path Expo Router forwards from it. */
export function isLockScreenPath(path: string): boolean {
  const value = path.trim();
  if (!value) return false;
  if (value.includes("://")) {
    try {
      const url = new URL(value);
      if (url.protocol !== "fitlogr:") return false;
      const host = url.hostname.toLowerCase();
      const pathname = url.pathname.replace(/\/+$/, "") || "/";
      if (host === "today" && pathname === "/") return true;
      if (!host && pathname === "/today") return true;
      return false;
    } catch {
      return false;
    }
  }
  const bare = value.split(/[?#]/)[0] ?? "";
  return bare === "today" || bare === "/today";
}

/** Log tab href for a Lock Screen tap. The date is the phone's local calendar day. */
export function redirectLockScreenPath(path: string, now = new Date()): string {
  if (!isLockScreenPath(path)) return path;
  return `/?date=${localDateISO(now)}&lock=${now.getTime()}`;
}

export function firstQueryValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

/** Keep the current day unless the route names a calendar date. */
export function selectedLogDate(current: string, dateParam: string | undefined): string {
  if (dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)) return dateParam;
  return current;
}

/**
 * A Lock Screen tap names today. A focus date that was already set must not
 * pull the log back to another day. A focus date that changes later still applies.
 */
export function shouldApplyFocusDate(
  lockParam: string | undefined,
  focusDate: string | null,
  focusDateAtLock: string | null,
): boolean {
  if (!focusDate || !/^\d{4}-\d{2}-\d{2}$/.test(focusDate)) return false;
  if (lockParam && focusDate === focusDateAtLock) return false;
  return true;
}
