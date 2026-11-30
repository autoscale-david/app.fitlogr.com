import type { SQLiteDatabase } from "expo-sqlite";

/**
 * Clears a local "not a meal" mark and drops a pending exclude that has not reached the server.
 * Returns the server photo id when one is stored, so the caller can DELETE the exclusion there too.
 * The scan status goes back to pending. There is no separate classified status on this table.
 */
export async function clearLocalPhotoExclusion(db: SQLiteDatabase, assetId: string): Promise<string | null> {
  const row = await db.getFirstAsync<{ remote_photo_id: string | null; scan_status: string }>(
    "SELECT remote_photo_id, scan_status FROM local_media_assets WHERE local_asset_id = ?",
    assetId,
  );
  if (!row) return null;
  if (row.scan_status === "excluded") {
    await db.runAsync(
      `UPDATE local_media_assets
       SET scan_status = 'pending', last_error = NULL, updated_at = ?
       WHERE local_asset_id = ?`,
      new Date().toISOString(),
      assetId,
    );
  }
  if (row.remote_photo_id) {
    await db.runAsync(
      `DELETE FROM sync_outbox
       WHERE entity_type = 'photo' AND entity_id = ? AND method = 'POST' AND path LIKE '%/exclude'`,
      row.remote_photo_id,
    );
  }
  return row.remote_photo_id;
}
