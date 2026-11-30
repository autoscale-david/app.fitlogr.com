import { describe, expect, it } from "vitest";
import { isDebugUserEmail } from "./debugUsers";

describe("isDebugUserEmail", () => {
  it("matches allowlisted debug users case-insensitively with whitespace trimmed", () => {
    expect(isDebugUserEmail("davidzhiliwu@gmail.com")).toBe(true);
    expect(isDebugUserEmail("  DavidZhiLiWu@Gmail.com ")).toBe(true);
  });

  it("returns false for non-debug users and signed-out states", () => {
    expect(isDebugUserEmail("someone@example.com")).toBe(false);
    expect(isDebugUserEmail("davidzhiliwu@example.com")).toBe(false);
    expect(isDebugUserEmail("")).toBe(false);
    expect(isDebugUserEmail(null)).toBe(false);
    expect(isDebugUserEmail(undefined)).toBe(false);
  });
});
