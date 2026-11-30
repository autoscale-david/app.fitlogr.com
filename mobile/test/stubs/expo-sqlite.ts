export interface SQLiteDatabase {
  execAsync(source: string): Promise<void>;
  runAsync(source: string, ...params: unknown[]): Promise<unknown>;
  getAllAsync<T>(source: string, ...params: unknown[]): Promise<T[]>;
  getFirstAsync<T>(source: string, ...params: unknown[]): Promise<T | null>;
}

export async function openDatabaseAsync(): Promise<SQLiteDatabase> {
  throw new Error("openDatabaseAsync is not available in unit tests");
}
