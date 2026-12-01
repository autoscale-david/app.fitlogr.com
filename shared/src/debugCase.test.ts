import { describe, expect, it } from "vitest";
import { DEBUG_CASE_LIMITS, DEBUG_CASE_TTL_MS, debugCaseReference } from "./debugCase";

describe("debug case reference", () => {
  it("formats user, local date, and case id", () => {
    expect(debugCaseReference("ada@example.com", "2026-11-29", "abc1234567")).toBe("ada@example.com:2026-11-29:abc1234567");
    expect(debugCaseReference("user-123", "2026-11-30", "abc1234567")).toBe("user-123:2026-11-30:abc1234567");
  });

  it("keeps each photo under a D1 row and expires the case after 14 days", () => {
    expect(DEBUG_CASE_TTL_MS).toBe(14 * 24 * 60 * 60 * 1000);
    expect(DEBUG_CASE_LIMITS.ttlMs).toBe(DEBUG_CASE_TTL_MS);
    expect(DEBUG_CASE_LIMITS.jpegMaxEdgePx).toBe(1024);
    expect(DEBUG_CASE_LIMITS.jpegQuality).toBe(0.75);
    expect(DEBUG_CASE_LIMITS.jpegTargetBytes).toBeLessThan(DEBUG_CASE_LIMITS.photoMaxBytes);
    expect(DEBUG_CASE_LIMITS.photoMaxBase64Chars).toBeLessThan(1_000_000);
    expect(DEBUG_CASE_LIMITS.payloadMaxChars).toBeLessThan(1_000_000);
  });
});
