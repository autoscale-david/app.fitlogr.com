import { describe, expect, it } from "vitest";
import { DEBUG_CASE_LIMITS } from "@fitlogr/shared";
import { ApiError } from "../http";
import { clampDebugPayload, decodeDebugJpeg } from "./payload";

describe("clampDebugPayload", () => {
  it("keeps a small payload unchanged", () => {
    const payload = { local_date: "2026-11-29", scope: "day", note: "lunch" };
    const clamped = clampDebugPayload(payload);
    expect(clamped.truncated).toBe(false);
    expect(clamped.json).toBe(JSON.stringify(payload));
  });

  it("shrinks oversized logs and keeps the rest of the case", () => {
    const logs = "x".repeat(DEBUG_CASE_LIMITS.payloadMaxChars + 50_000);
    const clamped = clampDebugPayload({ local_date: "2026-11-29", keep: "yes", logs });
    expect(clamped.truncated).toBe(true);
    expect(clamped.json.length).toBeLessThanOrEqual(DEBUG_CASE_LIMITS.payloadMaxChars);
    const parsed = JSON.parse(clamped.json) as { keep: string; local_date: string; truncated: boolean; logs: string };
    expect(parsed.keep).toBe("yes");
    expect(parsed.local_date).toBe("2026-11-29");
    expect(parsed.truncated).toBe(true);
    expect(parsed.logs.length).toBeLessThan(logs.length);
  });
});

describe("decodeDebugJpeg", () => {
  it("returns the JPEG bytes", () => {
    const bytes = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9);
    const decoded = decodeDebugJpeg(Buffer.from(bytes).toString("base64"));
    expect([...decoded.bytes]).toEqual([...bytes]);
  });

  it("rejects a payload that is not a JPEG and one that is too large", () => {
    expect(() => decodeDebugJpeg(Buffer.from("hello world!!").toString("base64"))).toThrow(ApiError);
    const huge = Buffer.alloc(DEBUG_CASE_LIMITS.photoMaxBytes + 1, 7);
    huge[0] = 0xff;
    huge[1] = 0xd8;
    try {
      decodeDebugJpeg(huge.toString("base64"));
      throw new Error("expected a size error");
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).status).toBe(413);
    }
  });
});
