import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  logDateAfterReviewNavigation,
  publishReviewLogDate,
  reviewLogTarget,
  shouldApplyFocusDateWithReview,
  subscribeReviewLogDate,
} from "./reviewLogNavigation";

const here = dirname(fileURLToPath(import.meta.url));

describe("review chart to log handoff", () => {
  it("opens the Log tab on the selected local day", () => {
    expect(reviewLogTarget("2026-11-18", "tap-1")).toEqual({
      pathname: "/",
      params: { date: "2026-11-18", review: "tap-1" },
    });
    expect(reviewLogTarget("2026-11-18T00:00:00.000Z", "tap-1").params.date).toBe("");
    expect(reviewLogTarget("11/18/2026", "tap-1").params.date).toBe("");
  });

  it("applies the day on first mount and again when Log is already on a different day", () => {
    const first = reviewLogTarget("2026-11-18", "first");
    expect(logDateAfterReviewNavigation("2026-12-02", first.params.date, first.params.review)).toBe("2026-11-18");

    let mounted = "2026-12-02";
    const stop = subscribeReviewLogDate((date) => {
      mounted = date;
    });
    publishReviewLogDate(first.params.date);
    expect(mounted).toBe("2026-11-18");

    mounted = "2026-11-19";
    const again = reviewLogTarget("2026-11-18", "second");
    expect(again.params.review).not.toBe(first.params.review);
    publishReviewLogDate(again.params.date);
    expect(mounted).toBe("2026-11-18");
    expect(logDateAfterReviewNavigation(mounted, again.params.date, again.params.review)).toBe("2026-11-18");
    stop();
    publishReviewLogDate("2026-11-20");
    expect(mounted).toBe("2026-11-18");
  });

  it("does not let a stale focus date replace the review day, and still follows a later focus date", () => {
    expect(shouldApplyFocusDateWithReview("tap-1", "2026-11-01", "2026-11-01", undefined, null)).toBe(false);
    expect(shouldApplyFocusDateWithReview("tap-1", "2026-11-02", "2026-11-01", undefined, null)).toBe(true);
    expect(shouldApplyFocusDateWithReview(undefined, "2026-11-01", null, undefined, null)).toBe(true);
    expect(shouldApplyFocusDateWithReview(undefined, "2026-11-01", null, "lock", "2026-11-01")).toBe(false);
    expect(shouldApplyFocusDateWithReview(undefined, "yesterday", null, undefined, null)).toBe(false);
  });

  it("keeps the current day when the route does not name a review visit", () => {
    expect(logDateAfterReviewNavigation("2026-11-01", undefined, undefined)).toBe("2026-11-01");
    expect(logDateAfterReviewNavigation("2026-11-01", "not-a-date", "tap")).toBe("2026-11-01");
    expect(logDateAfterReviewNavigation("2026-11-01", "2026-11-18", undefined)).toBe("2026-11-18");
    expect(publishReviewLogDate("2026-11-18T00:00:00Z")).toBeUndefined();
  });

  it("wires the Review overlay to the Log screen", () => {
    const review = readFileSync(join(here, "../app/(tabs)/review.tsx"), "utf8");
    const log = readFileSync(join(here, "../app/(tabs)/index.tsx"), "utf8");
    const charts = readFileSync(join(here, "../components/ReviewCharts.tsx"), "utf8");
    expect(review).toContain("publishReviewLogDate");
    expect(review).toContain("reviewLogTarget");
    expect(review).toContain("router.navigate");
    expect(review).toContain("reduceReviewSelection");
    expect(log).toContain("subscribeReviewLogDate");
    expect(log).toContain("logDateAfterReviewNavigation");
    expect(log).toContain("shouldApplyFocusDateWithReview");
    expect(charts).toContain("onPointerMove");
    expect(charts).toContain("onMouseMove");
    expect(charts).toContain("onMouseLeave");
    expect(charts).toContain("CHART_SCRUB_ACTIVATE_X");
    expect(charts).toContain("CHART_SCRUB_FAIL_Y");
    expect(charts).toContain("disableReanimated: true");
    expect(charts).toContain("Avg ");
  });
});
