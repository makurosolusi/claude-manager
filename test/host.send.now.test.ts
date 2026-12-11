import { describe, expect, test } from "bun:test";
import { buildHandlers, Subscribers } from "../src/host/host.dispatch.ts";
import type { HandlerContext } from "../src/host/host.socket.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import type { ManagerRegistry } from "../src/host/manager.registry.ts";
import { useTempHome } from "./test.home.ts";

useTempHome(); // the order log is written under HOME
const manager = { id: "m1" } as ManagerRecord;

function setup() {
  const calls: string[] = [];
  const registry = {
    status: () => ({ manager }),
    interrupt: async () => void calls.push("interrupt"),
    send: async (_id: string, text: string) => void calls.push(`send ${text}`),
  } as unknown as ManagerRegistry;
  const handlers = buildHandlers({ registry, approvals: {} as never, subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: () => null, agents: async () => null });
  const ctx = { conn: {}, push: () => {}, onClose: () => {} } as HandlerContext;
  return { calls, send: (extra: Record<string, unknown>) => handlers.send!({ managerId: "m1", text: "hello", uuid: "u1", ...extra }, ctx) };
}

describe("host send", () => {
  test("a message is written at once, with no interrupt, even while a turn runs", async () => {
    const s = setup();
    await s.send({});
    expect(s.calls).toEqual(["send hello"]);
  });

  test("now interrupts the running turn first, then writes the message", async () => {
    const s = setup();
    await s.send({ now: true });
    expect(s.calls).toEqual(["interrupt", "send hello"]);
  });

  test("a non-boolean now is refused and nothing is sent", async () => {
    const s = setup();
    await expect(s.send({ now: "yes" })).rejects.toThrow(/now must be true or false/);
    expect(s.calls).toEqual([]);
  });
});
