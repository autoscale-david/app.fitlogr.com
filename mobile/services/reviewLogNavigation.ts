import { selectedLogDate, shouldApplyFocusDate } from "./lockScreenLink";

const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface ReviewLogTarget {
  /** Log tab. The screen is `app/(tabs)/index.tsx`. */
  pathname: "/";
  params: { date: string; review: string };
}

/**
 * Opens the Log tab on a local calendar day.
 * `token` changes on every tap so a Log screen that is already mounted reapplies the day,
 * even when the date string itself did not change.
 */
export function reviewLogTarget(date: string, token: string): ReviewLogTarget {
  return {
    pathname: "/",
    params: {
      date: LOCAL_DATE.test(date) ? date : "",
      review: token,
    },
  };
}

/**
 * Day the Log tab should show after a Review overlay tap.
 * A review token forces that local day over whatever day is already selected.
 * Without a token, the existing date-param rule applies.
 */
export function logDateAfterReviewNavigation(current: string, dateParam: string | undefined, reviewToken: string | undefined): string {
  if (reviewToken && dateParam && LOCAL_DATE.test(dateParam)) return dateParam;
  return selectedLogDate(current, dateParam);
}

/**
 * A Review visit names the day. A focus date that was already set must not pull the log away.
 * A focus date that changes later (a photo just logged) still applies.
 * With no review token, lock-screen behavior is unchanged.
 */
export function shouldApplyFocusDateWithReview(
  reviewToken: string | undefined,
  focusDate: string | null,
  focusDateAtReview: string | null,
  lockParam: string | undefined,
  focusDateAtLock: string | null,
): boolean {
  if (reviewToken && focusDate === focusDateAtReview) return false;
  return shouldApplyFocusDate(lockParam, focusDate, focusDateAtLock);
}

type ReviewLogListener = (date: string) => void;

const reviewLogListeners = new Set<ReviewLogListener>();

/** Tell an already mounted Log screen which local day to open. No-op for anything that is not Y-M-D. */
export function publishReviewLogDate(date: string): void {
  if (!LOCAL_DATE.test(date)) return;
  for (const listener of reviewLogListeners) listener(date);
}

export function subscribeReviewLogDate(listener: ReviewLogListener): () => void {
  reviewLogListeners.add(listener);
  return () => {
    reviewLogListeners.delete(listener);
  };
}
