export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function localDateISO(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** `YYYY-MM-DD` from a calendar day or a longer timestamp. Empty when it is not a date. */
export function calendarDay(value: string | null | undefined): string {
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(value ?? "");
  return match?.[1] ?? "";
}

/**
 * Photo-library clocks are milliseconds. Older readers report seconds.
 * Values at or below zero are missing.
 */
export function timestampToDate(value: number | null | undefined): Date | null {
  if (value == null || !Number.isFinite(value) || value <= 0) return null;
  const millis = value > 1e12 ? value : value * 1000;
  const date = new Date(millis);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Local midnight, `daysBack` calendar days before `date`. `0` is the start of that local day. */
export function startOfLocalDay(date = new Date(), daysBack = 0): number {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - daysBack);
  return start.getTime();
}

export function addDays(dateISO: string, days: number): string {
  const date = parseLocalDate(dateISO);
  date.setDate(date.getDate() + days);
  return localDateISO(date);
}

export function parseLocalDate(dateISO: string): Date {
  const [year, month, day] = dateISO.split("-").map(Number);
  return new Date(year, month - 1, day);
}

export function atLocalTime(dateISO: string, hours: number, minutes: number): string {
  const date = parseLocalDate(dateISO);
  date.setHours(hours, minutes, 0, 0);
  return date.toISOString();
}

/** Sunday-start week, matching the Log mockup. */
export function startOfWeek(dateISO: string): string {
  const date = parseLocalDate(dateISO);
  return addDays(dateISO, -date.getDay());
}

export function formatCompactTime(iso: string): string {
  const date = new Date(iso);
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const suffix = date.getHours() >= 12 ? "p" : "a";
  const hour = date.getHours() % 12 || 12;
  return `${hour}:${minutes}${suffix}`;
}

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Local calendar date + 12-hour local clock, e.g. `Nov 29 @ 4:01pm`. Returns null for missing/invalid timestamps. */
export function formatLocalDateTime(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const month = SHORT_MONTHS[date.getMonth()];
  const day = date.getDate();
  const hour = date.getHours() % 12 || 12;
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const suffix = date.getHours() >= 12 ? "pm" : "am";
  return `${month} ${day} @ ${hour}:${minutes}${suffix}`;
}

const WEEKDAYS = ["S", "M", "T", "W", "T", "F", "S"];

export function weekdayLetter(dateISO: string): string {
  return WEEKDAYS[parseLocalDate(dateISO).getDay()];
}

export function dayNumber(dateISO: string): string {
  return String(parseLocalDate(dateISO).getDate());
}

export function formatHeading(dateISO: string, today = localDateISO()): string {
  if (dateISO === today) return "Today";
  if (dateISO === addDays(today, -1)) return "Yesterday";
  return parseLocalDate(dateISO).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

export function formatReviewDate(dateISO: string, today = localDateISO()): string {
  if (dateISO === today) return "Today";
  if (dateISO === addDays(today, -1)) return "Yesterday";
  return parseLocalDate(dateISO).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}
