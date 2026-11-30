export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** Seconds from the Retry-After header on a 429, when the server sent one. */
  readonly retryAfterSeconds: number | null;

  constructor(status: number, code: string, message: string, retryAfterSeconds: number | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** A server message that does not say what failed. Callers can replace these with a specific sentence. */
export function isGenericServerMessage(message: string): boolean {
  const text = message.trim().toLowerCase();
  return (
    text === "something went wrong" ||
    text.startsWith("something went wrong") ||
    text === "request failed" ||
    text.startsWith("request failed (") ||
    text === "internal error"
  );
}

/** Keeps a specific server sentence. A generic failure includes the status and code. */
export function messageFromErrorPayload(
  status: number,
  payload: { error?: { code?: string; message?: string } } | null,
): { code: string; message: string } {
  const code = payload?.error?.code?.trim() || "INTERNAL_ERROR";
  const raw = payload?.error?.message?.trim() ?? "";
  if (raw && !isGenericServerMessage(raw)) return { code, message: raw };
  const suffix = `(${status}${code ? ` ${code}` : ""})`;
  return { code, message: raw ? `${raw} ${suffix}` : `Request failed ${suffix}` };
}
