import { describe, expect, it } from "vitest";
import { ApiError, isGenericServerMessage, messageFromErrorPayload } from "../apiError";
import { analysisErrorMessage } from "./analysisError";

describe("analyze error messages", () => {
  it("keeps a specific server sentence and labels a generic failure with status and code", () => {
    expect(messageFromErrorPayload(400, { error: { code: "VALIDATION_ERROR", message: "Photo hash does not match" } })).toEqual({
      code: "VALIDATION_ERROR",
      message: "Photo hash does not match",
    });
    expect(messageFromErrorPayload(409, { error: { code: "CONFLICT", message: "This photo is already saved and could not be analyzed again. Try again." } }).message).toContain(
      "already saved",
    );
    const generic = messageFromErrorPayload(500, { error: { code: "INTERNAL_ERROR", message: "Something went wrong" } });
    expect(generic.code).toBe("INTERNAL_ERROR");
    expect(generic.message).toContain("500");
    expect(generic.message).toContain("INTERNAL_ERROR");
    expect(isGenericServerMessage(generic.message)).toBe(true);
    expect(messageFromErrorPayload(502, null).message).toContain("502");
  });

  it("turns Analyze Now's generic server error into an actionable sentence", () => {
    const generic = new ApiError(500, "INTERNAL_ERROR", "Something went wrong (500 INTERNAL_ERROR)");
    expect(analysisErrorMessage(generic)).toBe("Meal analysis failed on the server (500). Try again.");

    const upstream = new ApiError(502, "AI_UPSTREAM_ERROR", "Something went wrong");
    expect(analysisErrorMessage(upstream)).toBe("Meal analysis failed. Try again in a moment.");

    const unavailable = new ApiError(503, "INTERNAL_ERROR", "Request failed");
    expect(analysisErrorMessage(unavailable)).toBe("Meal analysis is unavailable right now. Try again in a moment.");

    const conflict = new ApiError(409, "CONFLICT", "This photo is already saved and could not be analyzed again. Try again.");
    expect(analysisErrorMessage(conflict)).toBe("This photo is already saved and could not be analyzed again. Try again.");

    const validation = new ApiError(400, "VALIDATION_ERROR", "Photo hash does not match");
    expect(analysisErrorMessage(validation)).toBe("Photo hash does not match");

    expect(analysisErrorMessage(new Error("socket hang up"))).toBe("The photo could not be sent. socket hang up");
  });
});
