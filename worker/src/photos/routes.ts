import type { Hono } from "hono";
import { CheckHashesRequestSchema, PhotoExcludeRequestSchema, PickerImportRequestSchema } from "@fitlogr/shared";
import { currentAuth, requireAuth } from "../auth/middleware";
import { ApiError, errorBody, readJson, requireDb } from "../http";
import type { AppEnv } from "../types";
import { createPickerSession, importPickerSession, pickerSessionStatus } from "./picker";
import { RateLimitError, analyzeUploadedPhoto, analyzeUploadedPhotos, checkPhotoHashes, excludePhoto, freshPhotoUrl, retryGoogleUpload, unexcludePhoto } from "./service";

export function registerPhotoRoutes(app: Hono<AppEnv>): void {
  app.post("/api/photos/picker/sessions", requireAuth(), async (c) => {
    const session = await createPickerSession(requireDb(c.env.DB), c.env, c.get("deps"), currentAuth(c.get("auth")).userId);
    return c.json(session);
  });

  app.get("/api/photos/picker/sessions/:sessionId", requireAuth(), async (c) => {
    const sessionId = requireSessionId(c.req.param("sessionId"));
    const status = await pickerSessionStatus(requireDb(c.env.DB), c.env, c.get("deps"), currentAuth(c.get("auth")).userId, sessionId);
    return c.json(status);
  });

  app.post("/api/photos/picker/sessions/:sessionId/import", requireAuth(), async (c) => {
    const sessionId = requireSessionId(c.req.param("sessionId"));
    const body = await readOptionalJson(c.req.raw);
    const parsed = PickerImportRequestSchema.safeParse(body);
    if (!parsed.success) throw new ApiError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid request");
    const summary = await importPickerSession(
      requireDb(c.env.DB),
      c.env,
      c.get("deps"),
      currentAuth(c.get("auth")).userId,
      sessionId,
      parsed.data,
    );
    return c.json(summary);
  });

  app.post("/api/photos/check-hashes", requireAuth(), async (c) => {
    const body = await readJson(c.req.raw, CheckHashesRequestSchema);
    const result = await checkPhotoHashes(requireDb(c.env.DB), currentAuth(c.get("auth")).userId, body.items);
    return c.json(result);
  });

  app.post("/api/photos/analyze", requireAuth(), async (c) => {
    let form: FormData;
    try {
      form = await c.req.raw.formData();
    } catch {
      throw new ApiError(400, "VALIDATION_ERROR", "Photo upload must be multipart form data");
    }
    const images = form.getAll("images").filter((value): value is File => value instanceof File);
    const image = form.get("image");
    const metadata = await readMetadata(form.get("metadata"));
    const userId = currentAuth(c.get("auth")).userId;
    try {
      const result = images.length > 0
        ? await analyzeUploadedPhotos(
            requireDb(c.env.DB),
            c.env,
            c.get("deps"),
            userId,
            await Promise.all(images.map(async (file) => ({ bytes: new Uint8Array(await file.arrayBuffer()), type: file.type }))),
            metadata,
          )
        : await analyzeUploadedPhoto(
            requireDb(c.env.DB),
            c.env,
            c.get("deps"),
            userId,
            await jpegFile(image),
            metadata,
          );
      return c.json(result.body, result.status);
    } catch (error) {
      if (error instanceof RateLimitError) {
        return c.json(errorBody(error.code, error.message, c.get("requestId")), 429, { "retry-after": String(error.retryAfter) });
      }
      throw error;
    }
  });

  app.post("/api/photos/:id/google-upload", requireAuth(), async (c) => {
    let form: FormData;
    try {
      form = await c.req.raw.formData();
    } catch {
      throw new ApiError(400, "VALIDATION_ERROR", "Photo upload must be multipart form data");
    }
    const image = form.get("image");
    if (!(image instanceof File)) throw new ApiError(400, "VALIDATION_ERROR", "image is required");
    const photo = await retryGoogleUpload(
      requireDb(c.env.DB),
      c.env,
      c.get("deps"),
      currentAuth(c.get("auth")).userId,
      c.req.param("id"),
      { bytes: new Uint8Array(await image.arrayBuffer()), type: image.type },
    );
    return c.json(photo);
  });

  app.get("/api/photos/:id/url", requireAuth(), async (c) => {
    const result = await freshPhotoUrl(requireDb(c.env.DB), c.env, c.get("deps"), currentAuth(c.get("auth")).userId, c.req.param("id"));
    return c.json(result);
  });

  app.post("/api/photos/:id/exclude", requireAuth(), async (c) => {
    await readExcludeBody(c.req.raw);
    const result = await excludePhoto(requireDb(c.env.DB), currentAuth(c.get("auth")).userId, c.req.param("id"), c.get("deps").now());
    return c.json(result);
  });

  app.delete("/api/photos/:id/exclude", requireAuth(), async (c) => {
    const result = await unexcludePhoto(requireDb(c.env.DB), currentAuth(c.get("auth")).userId, c.req.param("id"), c.get("deps").now());
    return c.json(result);
  });
}

function requireSessionId(value: string): string {
  if (!/^[A-Za-z0-9_-]{6,200}$/.test(value)) throw new ApiError(400, "VALIDATION_ERROR", "Picker session is not valid");
  return value;
}

async function jpegFile(value: unknown): Promise<{ bytes: Uint8Array; type: string }> {
  if (!(value instanceof File)) throw new ApiError(400, "VALIDATION_ERROR", "image is required");
  return { bytes: new Uint8Array(await value.arrayBuffer()), type: value.type };
}

async function readMetadata(value: File | string | null): Promise<unknown> {
  try {
    if (typeof value === "string") return JSON.parse(value);
    if (value instanceof File) return JSON.parse(await value.text());
  } catch {
    throw new ApiError(400, "VALIDATION_ERROR", "metadata must be JSON");
  }
  throw new ApiError(400, "VALIDATION_ERROR", "metadata is required");
}

async function readOptionalJson(request: Request): Promise<unknown> {
  const text = await request.text();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, "VALIDATION_ERROR", "Request body must be JSON");
  }
}

async function readExcludeBody(request: Request): Promise<void> {
  const text = await request.text();
  if (!text.trim()) {
    PhotoExcludeRequestSchema.parse({});
    return;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ApiError(400, "VALIDATION_ERROR", "Request body must be JSON");
  }
  const parsed = PhotoExcludeRequestSchema.safeParse(raw);
  if (!parsed.success) throw new ApiError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid request");
}
