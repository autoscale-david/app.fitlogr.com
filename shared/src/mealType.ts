import type { MealType } from "./schemas/meals";

/** Hour 0-23 in `timeZone`. Never the UTC hour. */
export function localHourInTimeZone(iso: string, timeZone: string): number | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  try {
    const hour = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "numeric",
      hourCycle: "h23",
    })
      .formatToParts(date)
      .find((part) => part.type === "hour")?.value;
    if (hour === undefined) return null;
    const parsed = Number(hour);
    return Number.isInteger(parsed) && parsed >= 0 && parsed <= 23 ? parsed : null;
  } catch {
    return null;
  }
}

export function mealTypeForLocalHour(hour: number): MealType {
  if (hour >= 5 && hour < 10) return "breakfast";
  if (hour >= 10 && hour < 15) return "lunch";
  if (hour >= 15 && hour < 17) return "snack";
  if (hour >= 17 && hour < 22) return "dinner";
  return "snack";
}

/**
 * The photo's local capture time wins when the model names a daypart that does not match.
 * Eggs at 7 PM stay dinner even when the model says breakfast, including when UTC is 3 AM.
 */
export function mealTypeForCapture(capturedAt: string, timeZone: string, suggested: MealType | null | undefined): MealType {
  const hour = localHourInTimeZone(capturedAt, timeZone);
  if (hour === null) return suggested ?? "meal";
  const clock = mealTypeForLocalHour(hour);
  if (!suggested || suggested === "meal") return clock;
  if (suggested === "breakfast" && clock !== "breakfast") return clock;
  if (suggested === "lunch" && (clock === "dinner" || clock === "breakfast")) return clock;
  if (suggested === "dinner" && clock === "breakfast") return "breakfast";
  return suggested;
}

/** Local clock label for the vision prompt, for example `7:07 PM (America/Los_Angeles)`. */
export function formatLocalCaptureLabel(iso: string, timeZone: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  try {
    const time = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "numeric",
      minute: "2-digit",
      hourCycle: "h12",
    }).format(date);
    return `${time} (${timeZone})`;
  } catch {
    return null;
  }
}
