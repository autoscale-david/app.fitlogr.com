import type { SQLiteDatabase } from "expo-sqlite";

export interface DebugEntry {
  at: string;
  area: string;
  message: string;
  detail: string | null;
}

const MAX_ENTRIES = 300;
const CREATE_DEBUG_LOG_SQL = `
CREATE TABLE IF NOT EXISTS debug_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  area TEXT NOT NULL,
  message TEXT NOT NULL,
  detail_json TEXT
)`;

const memoryBuffer: DebugEntry[] = [];
const listeners = new Set<() => void>();
let lastWriteError: string | null = null;

export function subscribeDebugLog(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getDebugLogWriteError(): string | null {
  return lastWriteError;
}

export function clearDebugLogMemoryForTests(): void {
  memoryBuffer.length = 0;
  lastWriteError = null;
}

function safeDetailJson(detail: unknown): string | null {
  if (detail === undefined) return null;
  try {
    const text = JSON.stringify(detail);
    return typeof text === "string" ? text.slice(0, 4000) : null;
  } catch (error) {
    return JSON.stringify({ serializeError: error instanceof Error ? error.message : String(error) });
  }
}

function recordMemory(entry: DebugEntry): void {
  memoryBuffer.unshift(entry);
  if (memoryBuffer.length > MAX_ENTRIES) memoryBuffer.length = MAX_ENTRIES;
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Listener errors must never block logging.
    }
  }
}

async function insertRow(db: SQLiteDatabase, row: DebugEntry): Promise<void> {
  await db.runAsync(
    `INSERT INTO debug_log (at, area, message, detail_json) VALUES (?, ?, ?, ?)`,
    row.at,
    row.area,
    row.message,
    row.detail,
  );
}

export async function debugLog(
  db: SQLiteDatabase,
  entry: { area: "photo" | "scan" | "analysis" | "health" | "sync"; message: string; detail?: unknown },
): Promise<void> {
  const row: DebugEntry = {
    at: new Date().toISOString(),
    area: entry.area,
    message: entry.message.slice(0, 500),
    detail: safeDetailJson(entry.detail),
  };
  recordMemory(row);
  try {
    try {
      await insertRow(db, row);
    } catch (firstError) {
      const msg = firstError instanceof Error ? firstError.message : String(firstError);
      if (/no such table/i.test(msg)) {
        await db.execAsync(CREATE_DEBUG_LOG_SQL);
        await insertRow(db, row);
      } else {
        throw firstError;
      }
    }
    lastWriteError = null;
  } catch (error) {
    lastWriteError = error instanceof Error ? error.message : String(error);
    return;
  }
  try {
    await db.runAsync(`DELETE FROM debug_log WHERE id NOT IN (SELECT id FROM debug_log ORDER BY id DESC LIMIT ${MAX_ENTRIES})`);
  } catch {
    // Pruning failure must not lose the entry already written.
  }
}

export async function listDebug(db: SQLiteDatabase): Promise<DebugEntry[]> {
  let persisted: DebugEntry[] = [];
  try {
    const rows = await db.getAllAsync<{ at: string; area: string; message: string; detail_json: string | null }>(
      `SELECT at, area, message, detail_json FROM debug_log ORDER BY id DESC LIMIT ${MAX_ENTRIES}`,
    );
    persisted = rows.map((row) => ({ at: row.at, area: row.area, message: row.message, detail: row.detail_json }));
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (/no such table/i.test(msg)) {
      try {
        await db.execAsync(CREATE_DEBUG_LOG_SQL);
      } catch {
        // Fall through to memory buffer.
      }
    } else {
      lastWriteError = msg;
    }
  }
  return mergeEntries(persisted, memoryBuffer);
}

function mergeEntries(persisted: DebugEntry[], inMemory: DebugEntry[]): DebugEntry[] {
  if (inMemory.length === 0) return persisted;
  if (persisted.length === 0) return [...inMemory];
  const seen = new Set(persisted.map(entryKey));
  const combined = [...persisted];
  for (const entry of inMemory) {
    const key = entryKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    combined.push(entry);
  }
  combined.sort((a, b) => b.at.localeCompare(a.at));
  return combined.slice(0, MAX_ENTRIES);
}

function entryKey(entry: DebugEntry): string {
  return `${entry.at}|${entry.area}|${entry.message}`;
}
