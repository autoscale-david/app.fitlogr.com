import { PhotoErrorReportRequestSchema } from "@fitlogr/shared";
import type { Hono } from "hono";
import { currentAuth, requireAuth } from "../auth/middleware";
import { readJson, requireDb } from "../http";
import type { AppEnv } from "../types";
import { savePhotoErrorReport } from "./errorReports";

export function registerErrorReportRoutes(app: Hono<AppEnv>): void {
  app.post("/api/photos/error-reports", requireAuth(), async (c) => {
    const body = await readJson(c.req.raw, PhotoErrorReportRequestSchema);
    const saved = await savePhotoErrorReport(requireDb(c.env.DB), currentAuth(c.get("auth")).userId, body, c.get("deps").now());
    return c.json({ id: saved.id, saved: true as const }, saved.created ? 201 : 200);
  });
}
