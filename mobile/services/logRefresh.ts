import { addDays, startOfWeek } from "./dates";

/** A pull waits this long for meal photos, then paints the day anyway. */
export const LOG_PHOTO_PRIME_BUDGET_MS = 400;

/**
 * iOS only starts pull-to-refresh when the scroll view can move.
 * A Log day with nothing logged is shorter than the screen. Review's charts
 * are taller than the screen, so the same RefreshControl already fires there.
 * `alwaysBounceVertical` allows the drag when content is smaller than the view.
 * The scroll view also has to be height-bounded (a parent with flex), otherwise
 * it grows to its content and the content is no longer smaller than the view.
 */
export function logPullScrollProps(): {
  alwaysBounceVertical: true;
  bounces: true;
  overScrollMode: "always";
} {
  return {
    alwaysBounceVertical: true,
    bounces: true,
    overScrollMode: "always",
  };
}

/** True when a vertical drag can start pull-to-refresh for this content height. */
export function logPullCanStart(
  contentHeight: number,
  viewportHeight: number,
  props: { bounces: boolean; alwaysBounceVertical: boolean } = logPullScrollProps(),
): boolean {
  if (!props.bounces || viewportHeight <= 0) return false;
  if (contentHeight > viewportHeight) return true;
  return props.alwaysBounceVertical;
}

export interface LogDayQuery {
  date: string;
  weekStart: string;
  weekEnd: string;
}

/** Local calendar day plus the Sunday-start week shown on the Log. Rejects timestamps so a UTC slice cannot move the day. */
export function logDayQuery(selectedLocalDate: string): LogDayQuery {
  if (!isLocalCalendarDate(selectedLocalDate)) {
    throw new Error("Log refresh needs a local calendar date");
  }
  const weekStart = startOfWeek(selectedLocalDate);
  return { date: selectedLocalDate, weekStart, weekEnd: addDays(weekStart, 6) };
}

export async function reloadLogSelection<TDay, TWeek>(
  selectedLocalDate: string,
  loaders: {
    loadDay: (date: string) => Promise<TDay>;
    loadWeek: (from: string, to: string) => Promise<TWeek>;
  },
): Promise<{ query: LogDayQuery; day: TDay; week: TWeek }> {
  const query = logDayQuery(selectedLocalDate);
  const [day, week] = await Promise.all([loaders.loadDay(query.date), loaders.loadWeek(query.weekStart, query.weekEnd)]);
  return { query, day, week };
}

/**
 * Resolves when `work` finishes or the budget elapses, whichever is first.
 * A slow photo lookup must not hold the pull spinner open.
 */
export function finishWithin(
  work: Promise<unknown>,
  budgetMs: number,
  schedule: (callback: () => void, ms: number) => () => void = defaultSchedule,
): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const cancel = schedule(() => {
      if (settled) return;
      settled = true;
      resolve();
    }, budgetMs);
    work.then(
      () => {
        if (settled) return;
        settled = true;
        cancel();
        resolve();
      },
      () => {
        if (settled) return;
        settled = true;
        cancel();
        resolve();
      },
    );
  });
}

function defaultSchedule(callback: () => void, ms: number): () => void {
  const id = setTimeout(callback, ms);
  return () => clearTimeout(id);
}

function isLocalCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}
