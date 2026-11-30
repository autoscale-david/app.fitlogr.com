import { z } from "zod";

export const ExpectedErrorCategorySchema = z.enum(["meal", "workout", "none"]);
export type ExpectedErrorCategory = z.infer<typeof ExpectedErrorCategorySchema>;

const OptionalKcal = z.number().min(0).max(20000).nullable().optional();
const OptionalMacro = z.number().min(0).max(2000).nullable().optional();

/** One user correction for a photo the model got wrong. `id` is chosen on the phone so a retry is the same row. */
export const PhotoErrorReportRequestSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{8,80}$/),
  local_asset_id: z.string().min(1).max(400),
  photo_id: z.string().min(1).max(80).nullable().optional(),
  capture_date: z.iso.date(),
  expected_category: ExpectedErrorCategorySchema,
  expected_label: z.string().max(120).optional().default(""),
  expected_calories_kcal: OptionalKcal,
  expected_protein_g: OptionalMacro,
  expected_carbs_g: OptionalMacro,
  expected_fat_g: OptionalMacro,
  created_at: z.iso.datetime().optional(),
});
export type PhotoErrorReportRequest = z.infer<typeof PhotoErrorReportRequestSchema>;

export const PhotoErrorReportResponseSchema = z.object({
  id: z.string(),
  saved: z.literal(true),
});
export type PhotoErrorReportResponse = z.infer<typeof PhotoErrorReportResponseSchema>;
