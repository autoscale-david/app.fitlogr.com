import type { SQLiteDatabase } from "expo-sqlite";
import { debugLog as writeLine, readDebugLog } from "../debugLog";

/**
 * The call shape main's code uses: `debugLog(db, { area, message, detail })`.
 * There is one log, in `services/debugLog.ts`. This forwards to it, so code written against either
 * shape ends up in the same report.
 */
export interface DebugEntry {
  at: string;
  area: string;
  message: string;
  detail: string | null;
}

export async function debugLog(_db: SQLiteDatabase, entry: { area: string; message: string; detail?: unknown }): Promise<void> {
  // An empty detail object adds nothing to the line.
  const detail = entry.detail && typeof entry.detail === "object" && Object.keys(entry.detail).length === 0 ? undefined : entry.detail;
  writeLine(entry.area, entry.message, detail);
}

/** Newest first, as the old screen listed them. */
export async function listDebug(_db: SQLiteDatabase): Promise<DebugEntry[]> {
  const lines = await readDebugLog(300);
  return lines.reverse().map((line) => ({ at: line.at, area: line.tag, message: line.message, detail: null }));
}
