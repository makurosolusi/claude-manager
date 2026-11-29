import { describe, expect, test } from "bun:test";
import { ordersCommand } from "../src/commands/orders.command.ts";
import { listOrders, writeOrder } from "../src/policy/policy.orders.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const S = "11111111-2222-4333-8444-555555555555"; // test-only session id
const captured = async (fn: () => unknown) => {
  const lines: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.join(" "));
  try {
    await fn();
  } finally {
    console.log = log;
  }
  return lines;
};

describe("orders command", () => {
  test("list shows active orders and clear revokes them", async () => {
    expect(await captured(() => ordersCommand.run([]))).toEqual(["No active owner orders."]);
    writeOrder(S, ["push", "control"], { source: "host" });
    expect((await captured(() => ordersCommand.run(["list"])))[0]).toContain("push, control until");
    expect(await captured(() => ordersCommand.run(["clear"]))).toEqual(["Revoked 1 owner order(s)."]);
    expect(listOrders()).toEqual([]);
  });

  test("sync is gone and unknown arguments are a usage error", async () => {
    await expect(ordersCommand.run(["sync"])).rejects.toThrow();
  });
});
