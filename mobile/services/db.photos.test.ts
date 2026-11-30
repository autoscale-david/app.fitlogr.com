import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { SQLiteDatabase } from "expo-sqlite";
import { healMealPhotoFile, loadMealPhotoAssets, markMealPhotosExcluded, migrate, readMeal, writeServerMeal } from "./db";

function database(): SQLiteDatabase {
  const raw = new DatabaseSync(":memory:");
  return {
    execAsync: async (sql: string) => {
      raw.exec(sql);
    },
    runAsync: async (sql: string, ...params: unknown[]) => raw.prepare(sql).run(...(params as never[])),
    getAllAsync: async <T>(sql: string, ...params: unknown[]) => raw.prepare(sql).all(...(params as never[])) as T[],
    getFirstAsync: async <T>(sql: string, ...params: unknown[]) => (raw.prepare(sql).get(...(params as never[])) as T | undefined) ?? null,
  };
}

describe("multi-photo meals in sqlite", () => {
  it("migrates photo arrays, keeps them across a second migrate, and excludes every linked photo", async () => {
    const db = database();
    await migrate(db);
    await migrate(db);
    await writeServerMeal(db, {
      id: "meal-izakaya",
      localDate: "2026-11-26",
      name: "Izakaya dinner",
      eatenAt: "2026-11-26T19:00:00.000Z",
      caloriesKcal: 900,
      proteinG: 40,
      carbsG: 70,
      fatG: 35,
      badge: "ai",
      photoId: "photo-eye",
      photoIds: ["photo-eye", "photo-top"],
      photoUrls: ["file://eye.jpg", "file://top.jpg"],
      items: [
        {
          id: "item-edamame",
          name: "Edamame",
          quantity: 1,
          unit: "bowl",
          estimatedGrams: 120,
          caloriesKcal: 180,
          proteinG: 12,
          carbsG: 14,
          fatG: 8,
          isUserEdited: false,
        },
      ],
    });
    await writeServerMeal(db, {
      id: "meal-izakaya",
      localDate: "2026-11-26",
      name: "Izakaya dinner",
      eatenAt: "2026-11-26T19:00:00.000Z",
      caloriesKcal: 900,
      proteinG: 40,
      carbsG: 70,
      fatG: 35,
      badge: "ai",
      photoId: "photo-eye",
    });
    const kept = await readMeal(db, "meal-izakaya");
    expect(kept?.photoIds).toEqual(["photo-eye", "photo-top"]);
    expect(kept?.photoUrls).toEqual(["file://eye.jpg", "file://top.jpg"]);
    expect(kept?.items?.map((item) => item.name)).toEqual(["Edamame"]);

    const now = "2026-11-26T19:10:00.000Z";
    await db.runAsync(
      `INSERT INTO local_media_assets (local_asset_id, uri, scan_status, remote_photo_id, meal_id, updated_at)
       VALUES (?, ?, 'meal', ?, ?, ?)`,
      "asset-eye",
      "file://eye.jpg",
      "photo-eye",
      "meal-izakaya",
      now,
    );
    await db.runAsync(
      `INSERT INTO local_media_assets (local_asset_id, uri, scan_status, remote_photo_id, meal_id, updated_at)
       VALUES (?, ?, 'meal', ?, ?, ?)`,
      "asset-top",
      "file://top.jpg",
      "photo-top",
      "meal-izakaya",
      now,
    );
    await markMealPhotosExcluded(db, "meal-izakaya", ["photo-eye", "photo-top"]);
    await migrate(db);
    const assets = await db.getAllAsync<{ local_asset_id: string; scan_status: string; meal_id: string | null }>(
      "SELECT local_asset_id, scan_status, meal_id FROM local_media_assets ORDER BY local_asset_id",
    );
    expect(assets).toEqual([
      { local_asset_id: "asset-eye", scan_status: "excluded", meal_id: null },
      { local_asset_id: "asset-top", scan_status: "excluded", meal_id: null },
    ]);
  });

  it("finds a library asset by meal or capture time and heals a dead cache path", async () => {
    const db = database();
    await migrate(db);
    await writeServerMeal(db, {
      id: "meal-soup",
      localDate: "2026-11-29",
      name: "Spicy Fish Soup",
      eatenAt: "2026-11-29T18:54:00.000Z",
      caloriesKcal: 1150,
      proteinG: 40,
      carbsG: 90,
      fatG: 30,
      badge: "ai",
      photoId: "photo-soup",
      photoIds: ["photo-soup"],
      photoUrls: ["file:///var/mobile/Containers/Data/Application/OLD/Library/Caches/ImageManipulator/soup.jpg"],
    });
    await db.runAsync(
      `INSERT INTO local_media_assets (
         local_asset_id, uri, scan_status, remote_photo_id, meal_id, captured_at, capture_date, updated_at
       ) VALUES (?, ?, 'meal', NULL, ?, ?, '2026-11-29', ?)`,
      "ph://soup",
      "file:///var/mobile/Containers/Data/Application/OLD/Library/Caches/ImageManipulator/soup.jpg",
      "meal-soup",
      "2026-11-29T18:54:00.000Z",
      "2026-11-29T18:55:00.000Z",
    );
    await db.runAsync(
      `INSERT INTO local_media_assets (local_asset_id, uri, scan_status, capture_date, captured_at, updated_at)
       VALUES ('ph://later', 'file://later.jpg', 'meal', '2026-11-29', '2026-11-29T23:30:00.000Z', '2026-11-29T23:30:00.000Z')`,
    );
    const found = await loadMealPhotoAssets(db, { photoId: "photo-missing", mealId: "meal-soup", localDate: "2026-11-29" });
    expect(found.map((row) => row.localAssetId).sort()).toEqual(["ph://later", "ph://soup"]);
    await healMealPhotoFile(db, {
      localAssetId: "ph://soup",
      mealId: "meal-soup",
      photoId: "photo-soup",
      storedUri: "meal-thumbs/meal-soup.jpg",
    });
    const meal = await readMeal(db, "meal-soup");
    expect(meal?.photoUrls).toEqual(["meal-thumbs/meal-soup.jpg"]);
    const healed = await db.getFirstAsync<{ thumb_uri: string; uri: string }>(
      "SELECT thumb_uri, uri FROM local_media_assets WHERE local_asset_id = ?",
      "ph://soup",
    );
    expect(healed).toEqual({ thumb_uri: "meal-thumbs/meal-soup.jpg", uri: "meal-thumbs/meal-soup.jpg" });
  });
});
