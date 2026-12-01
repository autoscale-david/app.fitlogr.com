import { DebugCaseCreateSchema, DebugCasePhotoUploadSchema, ResetDayRequestSchema } from "@fitlogr/shared";
import type { Hono } from "hono";
import { currentAuth, requireAuth } from "../auth/middleware";
import { ApiError, readJson, requireDb } from "../http";
import type { AppEnv } from "../types";
import { addDebugCasePhoto, createDebugCase, deleteDebugCase, getDebugCase, listDebugCases, readDebugCasePhoto } from "./cases";
import { resetLocalDay } from "./resetDay";

export function registerDebugCaseRoutes(app: Hono<AppEnv>): void {
  app.post("/api/debug/reset-day", requireAuth(), async (c) => {
    const body = await readJson(c.req.raw, ResetDayRequestSchema);
    const reset = await resetLocalDay(requireDb(c.env.DB), currentAuth(c.get("auth")).userId, body, c.get("deps").now());
    return c.json(reset);
  });

  app.post("/api/debug/cases", requireAuth(), async (c) => {
    const body = await readJson(c.req.raw, DebugCaseCreateSchema);
    const created = await createDebugCase(requireDb(c.env.DB), currentAuth(c.get("auth")).userId, body, c.get("deps").now());
    return c.json(created, 201);
  });

  app.get("/api/debug/cases", requireAuth(), async (c) => {
    const cases = await listDebugCases(requireDb(c.env.DB), currentAuth(c.get("auth")).userId, c.get("deps").now());
    return c.json(cases);
  });

  app.post("/api/debug/cases/:caseId/photos", requireAuth(), async (c) => {
    const caseId = debugCaseId(c.req.param("caseId"));
    if (!caseId) throw new ApiError(404, "NOT_FOUND", "Debug case not found");
    const body = await readJson(c.req.raw, DebugCasePhotoUploadSchema);
    const saved = await addDebugCasePhoto(requireDb(c.env.DB), currentAuth(c.get("auth")).userId, caseId, body, c.get("deps").now());
    return c.json(saved, 201);
  });

  app.get("/api/debug/cases/:caseId/photos/:photoId", requireAuth(), async (c) => {
    const caseId = debugCaseId(c.req.param("caseId"));
    const photoId = debugPhotoId(c.req.param("photoId"));
    if (!caseId || !photoId) throw new ApiError(404, "NOT_FOUND", "Debug photo not found");
    const bytes = await readDebugCasePhoto(requireDb(c.env.DB), currentAuth(c.get("auth")).userId, caseId, photoId, c.get("deps").now());
    return new Response(bytes, {
      status: 200,
      headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=0" },
    });
  });

  app.get("/api/debug/cases/:caseId", requireAuth(), async (c) => {
    const caseId = debugCaseId(c.req.param("caseId"));
    if (!caseId) throw new ApiError(404, "NOT_FOUND", "Debug case not found");
    const row = await getDebugCase(requireDb(c.env.DB), currentAuth(c.get("auth")).userId, caseId, c.get("deps").now());
    return c.json(row);
  });

  app.delete("/api/debug/cases/:caseId", requireAuth(), async (c) => {
    const caseId = debugCaseId(c.req.param("caseId"));
    if (!caseId) throw new ApiError(404, "NOT_FOUND", "Debug case not found");
    await deleteDebugCase(requireDb(c.env.DB), currentAuth(c.get("auth")).userId, caseId, c.get("deps").now());
    return c.json({ deleted: true as const });
  });
}

function debugCaseId(value: string | undefined): string | null {
  const id = (value ?? "").trim().toLowerCase();
  return /^[a-f0-9]{10}$/.test(id) ? id : null;
}

function debugPhotoId(value: string | undefined): string | null {
  const id = (value ?? "").trim().toLowerCase();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id) ? id : null;
}
