import { describe, expect, it } from "vitest";
import type { AnalyzePhotoResponse, Meal } from "@fitlogr/shared";
import { DatabaseSync } from "node:sqlite";
import { SCAN_STATUS_ON_CONFLICT, buildStoredEstimate, mergedScanStatus } from "./storedEstimate";

const meal = {
  id: "meal-1",
  name: "Family dinner",
  calories_kcal: 503,
  protein_g: 30,
  carbs_g: 40,
  fat_g: 20,
  items: [{ id: "i", meal_id: "meal-1", sort_order: 0, name: "Fries", quantity: 1, unit: "serving", estimated_grams: null, calories_kcal: 503, protein_g: 30, carbs_g: 40, fat_g: 20, is_user_edited: false, created_at: "", updated_at: "", deleted_at: null }],
} as Meal;

describe("per-photo estimates", () => {
  it("keeps each photo's reason and calories instead of the saved meal total", () => {
    const analyzed = {
      outcome: "meal",
      estimate: { kind: "meal", kcal: 503, reason: "fried eggs only", confidence: 0.8, items: [{ name: "Eggs", kcal: 503 }] },
      photo: { id: "p0", status: "analyzed_meal", is_meal: true, google_media_item_id: null, google_status: "none", content_sha256: "a".repeat(64), duplicate_of_photo_id: null },
      meal,
      groups: [
        {
          photo_indexes: [0],
          meal_id: "meal-1",
          outcome: "meal",
          estimate: { kind: "meal", kcal: 143, reason: "fries on the plate", confidence: 0.7, items: [{ name: "Fries", kcal: 143 }] },
        },
        {
          photo_indexes: [1],
          meal_id: "meal-1",
          outcome: "attached",
          estimate: { kind: "meal", kcal: 90, reason: "kiwi wedge", confidence: 0.6, items: [{ name: "Kiwi", kcal: 90 }] },
        },
      ],
    } as AnalyzePhotoResponse;
    const fries = buildStoredEstimate(analyzed, meal, 0);
    const kiwi = buildStoredEstimate(analyzed, meal, 1);
    expect(fries).toMatchObject({ kcal: 143, reason: "fries on the plate" });
    expect(kiwi).toMatchObject({ kcal: 90, reason: "kiwi wedge" });
    expect(kiwi?.reason).not.toBe("fried eggs only");
  });

  it("does not downgrade a logged photo to duplicate", () => {
    expect(mergedScanStatus("meal", "duplicate")).toBe("meal");
    expect(mergedScanStatus("duplicate", "meal")).toBe("meal");
    const raw = new DatabaseSync(":memory:");
    raw.exec(`CREATE TABLE local_media_assets (local_asset_id TEXT PRIMARY KEY, scan_status TEXT NOT NULL)`);
    raw.prepare("INSERT INTO local_media_assets (local_asset_id, scan_status) VALUES ('photo', 'meal')").run();
    raw.prepare(`INSERT INTO local_media_assets (local_asset_id, scan_status) VALUES ('photo', 'duplicate')
      ON CONFLICT(local_asset_id) DO UPDATE SET scan_status = ${SCAN_STATUS_ON_CONFLICT}`).run();
    const row = raw.prepare("SELECT scan_status FROM local_media_assets").get() as { scan_status: string };
    expect(row.scan_status).toBe("meal");
  });
});
