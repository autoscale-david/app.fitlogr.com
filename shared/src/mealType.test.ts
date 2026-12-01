import { describe, expect, it } from "vitest";
import { formatLocalCaptureLabel, localHourInTimeZone, mealTypeForCapture } from "./mealType";

describe("meal type from the photo clock", () => {
  it("types 7:07 PM Pacific as dinner even though UTC is 3 AM", () => {
    const captured = "2026-12-01T03:07:44.856Z";
    expect(localHourInTimeZone(captured, "America/Los_Angeles")).toBe(19);
    expect(localHourInTimeZone(captured, "UTC")).toBe(3);
    expect(mealTypeForCapture(captured, "America/Los_Angeles", "breakfast")).toBe("dinner");
    expect(formatLocalCaptureLabel(captured, "America/Los_Angeles")).toContain("7:07");
  });

  it("keeps lunch when the local hour and the model agree", () => {
    expect(mealTypeForCapture("2026-11-23T19:30:00.000Z", "America/Los_Angeles", "lunch")).toBe("lunch");
  });
});
