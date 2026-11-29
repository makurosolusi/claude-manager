import { describe, expect, test } from "bun:test";
import { recordHostOrder } from "../src/host/host.orders.ts";
import { listOrders } from "../src/policy/policy.orders.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const M = "11111111-2222-4333-8444-666666666666"; // test-only manager session id

describe("recordHostOrder", () => {
  test("an owner order sent through the host becomes a trusted order", () => {
    recordHostOrder(M, "push ke origin", "dev-phone-1", () => undefined);
    expect(listOrders().map((o) => [o.session, o.order.caps, o.order.source])).toEqual([[M, ["push"], "host"]]);
  });

  test("host notes and questions order nothing", () => {
    for (const text of ["[claude-manager] Owner approved: coder.push.", "sudah push?"]) recordHostOrder(M, text, "loopback", () => undefined);
    expect(listOrders()).toEqual([]);
  });
});
