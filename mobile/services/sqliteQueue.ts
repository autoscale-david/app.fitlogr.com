/**
 * One transaction at a time on the shared SQLite connection.
 * A call made while a transaction is already open runs in that transaction,
 * so account sync, Health, and a photo scan cannot nest or commit each other's work.
 */
export function serializeSqliteTransactions<T extends { withTransactionAsync: (...args: never[]) => Promise<unknown> }>(database: T): T {
  const original = database.withTransactionAsync.bind(database) as (task: () => Promise<unknown>) => Promise<unknown>;
  let depth = 0;
  let tail: Promise<void> = Promise.resolve();
  database.withTransactionAsync = ((task: () => Promise<unknown>) => {
    if (depth > 0) return task();
    const run = tail.then(() =>
      original(async () => {
        depth += 1;
        try {
          return await task();
        } finally {
          depth -= 1;
        }
      }),
    );
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }) as T["withTransactionAsync"];
  return database;
}
