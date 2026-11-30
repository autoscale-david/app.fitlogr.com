import Constants from "expo-constants";
import type { AuthSessionResponse, AuthRefreshResponse, MeResponse, Settings, SyncChangesResponse } from "@fitlogr/shared";
import { errorText, isTransportFailure, multipartJpeg, multipartJpegs } from "./photos/multipart";
import { clearSession, readSession, saveSession } from "./session";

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

function retryAfter(response: Response): number | null {
  const value = Number(response.headers.get("retry-after"));
  return Number.isFinite(value) && value > 0 ? Math.ceil(value) : null;
}

export class OfflineError extends Error {
  /** The thrown fetch message. Shown in the debug log, not as the user-facing sentence. */
  readonly reason: string;

  constructor(reason = "The request did not reach fitlogr") {
    super("You are offline");
    this.name = "OfflineError";
    this.reason = reason;
  }
}

export class SessionExpired extends Error {
  constructor() {
    super("Sign in again");
    this.name = "SessionExpired";
  }
}

export function apiBaseUrl(): string {
  const extra = Constants.expoConfig?.extra;
  if (extra && typeof extra === "object" && "apiBaseUrl" in extra && typeof extra.apiBaseUrl === "string") {
    return extra.apiBaseUrl.replace(/\/$/, "");
  }
  return "https://fitlogr.com/api";
}

let refreshing: Promise<void> | null = null;

async function refreshTokens(): Promise<void> {
  if (!refreshing) {
    refreshing = doRefresh().finally(() => {
      refreshing = null;
    });
  }
  await refreshing;
}

async function doRefresh(): Promise<void> {
  const current = await readSession();
  if (!current.refreshToken) throw new SessionExpired();
  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl()}/auth/refresh`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ refresh_token: current.refreshToken }),
    });
  } catch (error) {
    throw classifyTransport(error);
  }
  if (response.status === 401) {
    await clearSession();
    throw new SessionExpired();
  }
  const payload = (await response.json().catch(() => null)) as AuthRefreshResponse | null;
  if (!response.ok || !payload?.access_token || !payload.refresh_token) {
    throw new ApiError(response.status, "AUTH_INVALID", "Could not refresh the session");
  }
  await saveSession(payload);
}

export async function apiRequest<T>(method: string, path: string, body?: unknown, authenticated = true): Promise<T> {
  return send<T>(method, path, body, authenticated, false, false);
}

async function send<T>(
  method: string,
  path: string,
  body: unknown,
  authenticated: boolean,
  retried: boolean,
  transportRetried: boolean,
): Promise<T> {
  const session = authenticated ? await readSession() : { accessToken: null, refreshToken: null, expiresAt: null };
  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl()}${path}`, {
      method,
      headers: {
        accept: "application/json",
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(session.accessToken ? { authorization: `Bearer ${session.accessToken}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    if (!transportRetried && isTransportFailure(error)) {
      await wait(500);
      return send<T>(method, path, body, authenticated, retried, true);
    }
    throw classifyTransport(error);
  }
  if (response.status === 401 && authenticated && !retried && session.refreshToken && path !== "/auth/refresh") {
    await refreshTokens();
    return send<T>(method, path, body, authenticated, true, transportRetried);
  }
  const payload = (await response.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
  if (!response.ok) {
    if (response.status === 401) throw new SessionExpired();
    throw new ApiError(
      response.status,
      payload?.error?.code ?? "INTERNAL_ERROR",
      payload?.error?.message ?? "Request failed",
      retryAfter(response),
    );
  }
  return payload as T;
}

export const api = {
  startGoogle: (body: unknown) => apiRequest<{ authorize_url: string; expires_at: string }>("POST", "/auth/google/start", body, false),
  exchange: (body: unknown) => apiRequest<AuthSessionResponse>("POST", "/auth/exchange", body, false),
  logout: () => apiRequest<{ ok: true }>("POST", "/auth/logout", {}),
  me: () => apiRequest<MeResponse>("GET", "/me"),
  putSettings: (body: unknown) => apiRequest<Settings>("PUT", "/settings", body),
  sync: (since?: string) =>
    apiRequest<SyncChangesResponse>("GET", `/sync/changes?limit=200${since ? `&since=${encodeURIComponent(since)}` : ""}`),
  send: apiRequest,
  upload: apiForm,
  uploadJpeg,
  uploadJpegs,
};

export async function uploadJpeg<T>(path: string, metadata: unknown, jpeg: Uint8Array): Promise<T> {
  const { body, contentType } = multipartJpeg(metadata, jpeg);
  return sendBytes<T>(path, body, contentType, false, false);
}

export async function uploadJpegs<T>(path: string, metadata: unknown, jpegs: readonly Uint8Array[]): Promise<T> {
  const { body, contentType } = multipartJpegs(metadata, jpegs, "images");
  return sendBytes<T>(path, body, contentType, false, false);
}

export async function apiForm<T>(path: string, form: FormData): Promise<T> {
  return sendForm<T>(path, form, false);
}

async function sendBytes<T>(
  path: string,
  body: Uint8Array,
  contentType: string,
  retried: boolean,
  transportRetried: boolean,
): Promise<T> {
  const session = await readSession();
  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl()}${path}`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": contentType,
        ...(session.accessToken ? { authorization: `Bearer ${session.accessToken}` } : {}),
      },
      body: body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer,
    });
  } catch (error) {
    if (!transportRetried && isTransportFailure(error)) {
      await wait(500);
      return sendBytes<T>(path, body, contentType, retried, true);
    }
    throw classifyTransport(error);
  }
  if (response.status === 401 && !retried && session.refreshToken) {
    await refreshTokens();
    return sendBytes<T>(path, body, contentType, true, transportRetried);
  }
  const payload = (await response.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
  if (!response.ok) {
    if (response.status === 401) throw new SessionExpired();
    throw new ApiError(
      response.status,
      payload?.error?.code ?? "INTERNAL_ERROR",
      payload?.error?.message ?? "Request failed",
      retryAfter(response),
    );
  }
  return payload as T;
}

function classifyTransport(error: unknown): Error {
  if (isTransportFailure(error)) return new OfflineError(errorText(error));
  return error instanceof Error ? error : new Error(errorText(error));
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function sendForm<T>(path: string, form: FormData, retried: boolean): Promise<T> {
  const session = await readSession();
  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl()}${path}`, {
      method: "POST",
      headers: {
        accept: "application/json",
        ...(session.accessToken ? { authorization: `Bearer ${session.accessToken}` } : {}),
      },
      body: form,
    });
  } catch (error) {
    throw classifyTransport(error);
  }
  if (response.status === 401 && !retried && session.refreshToken) {
    await refreshTokens();
    return sendForm<T>(path, form, true);
  }
  const payload = (await response.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
  if (!response.ok) {
    if (response.status === 401) throw new SessionExpired();
    throw new ApiError(
      response.status,
      payload?.error?.code ?? "INTERNAL_ERROR",
      payload?.error?.message ?? "Request failed",
      retryAfter(response),
    );
  }
  return payload as T;
}
