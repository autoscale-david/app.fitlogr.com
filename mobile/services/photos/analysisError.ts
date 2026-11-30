import { ApiError, isGenericServerMessage } from "../apiError";
import { errorText } from "./multipart";

/**
 * Turns a failed Analyze Now request into a sentence that says what failed.
 * A generic server body such as "Something went wrong" is replaced with the status and code.
 */
export function analysisErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const raw = error.message.trim();
    if (raw && !isGenericServerMessage(raw)) return raw;
    if (error.code === "AI_UPSTREAM_ERROR" || error.status === 502) return "Meal analysis failed. Try again in a moment.";
    if (error.status === 503) return "Meal analysis is unavailable right now. Try again in a moment.";
    if (error.status === 413) return "That photo is too large to analyze.";
    if (error.status === 415) return "That photo must be a JPEG.";
    if (error.status === 409) return "This photo is already saved and could not be analyzed again. Try again.";
    const code = error.code && error.code !== "INTERNAL_ERROR" ? ` ${error.code}` : "";
    if (error.status >= 500) return `Meal analysis failed on the server (${error.status}${code}). Try again.`;
    return raw || `Could not analyze this photo (${error.status}${code}).`;
  }
  return `The photo could not be sent. ${errorText(error)}`;
}
