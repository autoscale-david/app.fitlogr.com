import { describe, expect, it } from "vitest";
import { serializeSqliteTransactions } from "./sqliteQueue";

describe("sqlite transaction queue", () => {
  it("runs nested work inside the open transaction and serializes a second caller", async () => {
    let active = 0;
    let maxActive = 0;
    const database = {
      async withTransactionAsync<T>(task: () => Promise<T>): Promise<T> {
        if (active > 0) throw new Error("cannot start a transaction within a transaction");
        active += 1;
        maxActive = Math.max(maxActive, active);
        try {
          const value = await task();
          if (active === 0) throw new Error("cannot commit - no transaction is active");
          return value;
        } finally {
          active -= 1;
        }
      },
    };
    const wrapped = serializeSqliteTransactions(database);
    const order: string[] = [];
    await Promise.all([
      wrapped.withTransactionAsync(async () => {
        order.push("outer-start");
        await delay(15);
        await wrapped.withTransactionAsync(async () => {
          order.push("nested");
          await delay(5);
        });
        order.push("outer-end");
      }),
      wrapped.withTransactionAsync(async () => {
        order.push("second");
      }),
    ]);
    expect(maxActive).toBe(1);
    expect(order.indexOf("nested")).toBeGreaterThan(order.indexOf("outer-start"));
    expect(order.indexOf("nested")).toBeLessThan(order.indexOf("outer-end"));
    expect(order.indexOf("second")).toBeGreaterThan(order.indexOf("outer-end"));
  });
});

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
