import { z } from "zod";
import { DEBUG_CASE_LIMITS, DEBUG_CASE_SCOPES } from "../debugCase";

export const DebugCaseScopeSchema = z.enum(DEBUG_CASE_SCOPES);

export const DebugCaseCreateSchema = z.object({
  local_date: z.iso.date(),
  scope: DebugCaseScopeSchema,
  payload: z.unknown(),
});
export type DebugCaseCreate = z.infer<typeof DebugCaseCreateSchema>;

export const DebugCaseCreatedSchema = z.object({
  case_id: z.string().regex(/^[a-f0-9]{10}$/),
  reference: z.string().min(1),
  expires_at: z.iso.datetime(),
});
export type DebugCaseCreated = z.infer<typeof DebugCaseCreatedSchema>;

export const DebugCasePhotoUploadSchema = z.object({
  asset_id: z.string().min(1).max(400).nullable().optional(),
  photo_id: z.string().min(1).max(80).nullable().optional(),
  filename: z.string().min(1).max(180).optional(),
  sort_order: z.number().int().min(0).max(500).optional(),
  metadata: z.unknown().optional(),
  image_base64: z.string().min(8).max(DEBUG_CASE_LIMITS.photoMaxBase64Chars),
});
export type DebugCasePhotoUpload = z.infer<typeof DebugCasePhotoUploadSchema>;
