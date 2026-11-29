import type { SQLiteDatabase } from "expo-sqlite";

export interface DebugEntry {
  at: string;
  area: string;
  message: string;
  detail: string | null;
}

export async function debugLog(
  db: SQLiteDatabase,
  entry: { area: "photo" | "scan" | "analysis" | "health"; message: string; detail?: unknown },
): Promise<void> {
  try {
    const detail = entry.detail === undefined ? null : JSON.stringify(entry.detail).slice(0, 4000);
    await db.runAsync(
      `INSERT INTO debug_log (at, area, message, detail_json) VALUES (?, ?, ?, ?)`,
      new Date().toISOString(),
      entry.area,
      entry.message.slice(0, 500),
      detail,
    );
    await db.runAsync(`DELETE FROM debug_log WHERE id NOT IN (SELECT id FROM debug_log ORDER BY id DESC LIMIT 300)`);
  } catch {
    // A log write must not stop a meal from being saved.
  }
}

export async function listDebug(db: SQLiteDatabase): Promise<DebugEntry[]> {
  const rows = await db.getAllAsync<{ at: string; area: string; message: string; detail_json: string | null }>(
    `SELECT at, area, message, detail_json FROM debug_log ORDER BY id DESC LIMIT 300`,
  );
  return rows.map((row) => ({ at: row.at, area: row.area, message: row.message, detail: row.detail_json }));
}
