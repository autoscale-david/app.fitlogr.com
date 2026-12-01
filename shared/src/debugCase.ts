import { z } from "zod";

/** How long a debug upload stays on fitlogr.com before a later write purges it. */
export const DEBUG_CASE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export const DEBUG_CASE_SCOPES = ["global", "day", "event"] as const;
export type DebugCaseScope = (typeof DEBUG_CASE_SCOPES)[number];

/**
 * Caps for a debug JPEG stored in a D1 row. The phone resizes to `jpegMaxEdgePx` at
 * `jpegQuality` and keeps the file near `jpegTargetBytes`, under the row limit.
 */
export const DEBUG_CASE_LIMITS = {
  ttlMs: DEBUG_CASE_TTL_MS,
  payloadMaxChars: 600_000,
  photoMaxBytes: 650_000,
  photoMaxBase64Chars: 900_000,
  photosPerCase: 80,
  jpegMaxEdgePx: 1024,
  jpegQuality: 0.75,
  jpegTargetBytes: 600_000,
} as const;

/** `<user>:<local YYYY-MM-DD>:<case id>` copied after a debug upload. */
export function debugCaseReference(user: string, localDate: string, caseId: string): string {
  return `${user}:${localDate}:${caseId}`;
}

/** Hard-reset one local calendar day so those photos can be analyzed again. */
export const ResetDayRequestSchema = z.object({
  local_date: z.iso.date(),
});
export type ResetDayRequest = z.infer<typeof ResetDayRequestSchema>;
