import { localDateISO, parseLocalDate } from "./dates";

const LOCAL_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Settings → My Data → Debug Log. The day list, not one day. */
export const SETTINGS_DEBUG_LOG_HREF = "/settings/debug" as const;

export type DailyDebugLogHref = {
  pathname: "/settings/photos/[date]";
  params: { date: string };
};

/** A real local calendar day. Timestamps are rejected so a UTC prefix is never the day. */
export function isLocalCalendarDate(value: string): boolean {
  if (!LOCAL_DAY.test(value)) return false;
  return localDateISO(parseLocalDate(value)) === value;
}

/**
 * Daily debug log for the Log view's selected local calendar date.
 * Push this href so Back returns to the Log tab. An invalid value opens today.
 */
export function dailyDebugLogRoute(selectedDate: string): DailyDebugLogHref {
  const date = isLocalCalendarDate(selectedDate) ? selectedDate : localDateISO();
  return { pathname: "/settings/photos/[date]", params: { date } };
}

/** URL form of {@link dailyDebugLogRoute}, e.g. `/settings/photos/2026-12-02`. */
export function dailyDebugLogPath(selectedDate: string): string {
  return `/settings/photos/${dailyDebugLogRoute(selectedDate).params.date}`;
}
