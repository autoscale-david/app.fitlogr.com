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

const EXPECTED_COLS = new Set(["id", "at", "area", "message", "detail_json"]);

const memoryBuffer: DebugEntry[] = [];
const listeners = new Set<() => void>();
let lastWriteError: string | null = null;

interface PragmaColumn {
  name: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

/**
 * Ensures `debug_log` has `(id, at, area, message, detail_json)`.
 * Upgrades legacy installs (such as `a4c80c4`, which had `tag TEXT NOT NULL` and no `area`/`detail_json`)
 * cleanly while preserving existing rows.
 */
export async function ensureDebugLogTable(db: SQLiteDatabase): Promise<void> {
  await db.execAsync(CREATE_DEBUG_LOG_SQL);
  const columns = await db.getAllAsync<PragmaColumn>("PRAGMA table_info(debug_log)");
  if (columns.length === 0) return;
  const names = new Set(columns.map((col) => col.name));
  const hasIncompatibleNotNull = columns.some(
    (col) => !EXPECTED_COLS.has(col.name) && col.pk === 0 && col.notnull === 1 && col.dflt_value == null,
  );
  if (hasIncompatibleNotNull) {
    const areaExpr = names.has("area")
      ? names.has("tag")
        ? "COALESCE(area, tag, 'scan')"
        : "COALESCE(area, 'scan')"
      : names.has("tag")
        ? "COALESCE(tag, 'scan')"
        : "'scan'";
    const atExpr = names.has("at") ? "COALESCE(at, '')" : "''";
    const msgExpr = names.has("message") ? "COALESCE(message, '')" : "''";
    const detailExpr = names.has("detail_json") ? "detail_json" : "NULL";
    await db.execAsync(`
      DROP TABLE IF EXISTS debug_log_migrated;
      CREATE TABLE debug_log_migrated (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        area TEXT NOT NULL,
        message TEXT NOT NULL,
        detail_json TEXT
      );
      INSERT INTO debug_log_migrated (at, area, message, detail_json)
        SELECT ${atExpr}, ${areaExpr}, ${msgExpr}, ${detailExpr} FROM debug_log ORDER BY id ASC;
      DROP TABLE debug_log;
      ALTER TABLE debug_log_migrated RENAME TO debug_log;
    `);
    return;
  }
  const missing: [string, string][] = [
    ["at", "ALTER TABLE debug_log ADD COLUMN at TEXT NOT NULL DEFAULT ''"],
    ["area", "ALTER TABLE debug_log ADD COLUMN area TEXT NOT NULL DEFAULT 'scan'"],
    ["message", "ALTER TABLE debug_log ADD COLUMN message TEXT NOT NULL DEFAULT ''"],
    ["detail_json", "ALTER TABLE debug_log ADD COLUMN detail_json TEXT"],
  ];
  for (const [col, sql] of missing) {
    if (!names.has(col)) {
      await db.execAsync(sql);
    }
  }
}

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
      if (/no such table|no such column|has no column named|not null constraint/i.test(msg)) {
        await ensureDebugLogTable(db);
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
    if (/no such table|no such column|has no column named/i.test(msg)) {
      try {
        await ensureDebugLogTable(db);
        const rows = await db.getAllAsync<{ at: string; area: string; message: string; detail_json: string | null }>(
          `SELECT at, area, message, detail_json FROM debug_log ORDER BY id DESC LIMIT ${MAX_ENTRIES}`,
        );
        persisted = rows.map((row) => ({ at: row.at, area: row.area, message: row.message, detail: row.detail_json }));
        lastWriteError = null;
      } catch (retryError) {
        lastWriteError = retryError instanceof Error ? retryError.message : String(retryError);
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
