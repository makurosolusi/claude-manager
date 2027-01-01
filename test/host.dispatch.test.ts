import { describe, expect, test } from "bun:test";
import type { Warning } from "../src/host/health.ts";
import { buildHandlers, Subscribers } from "../src/host/host.dispatch.ts";
import type { HandlerContext } from "../src/host/host.socket.ts";
import type { HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import type { ManagerRegistry } from "../src/host/manager.registry.ts";
import { useTempHome } from "./test.home.ts";

const warning: Warning = { code: "crashed", severity: "warn", message: "x", primaryAction: { label: "Resume", verb: "recover", args: {} } };
const manager = { id: "m1" } as ManagerRecord;
const registry = { status: () => ({ manager, events: [], openCalls: [], approvals: [] }) } as unknown as ManagerRegistry;

function setup() {
  const subscribers = new Subscribers();
  const handlers = buildHandlers({ registry, approvals: {} as never, subscribers, restore: () => "noop", health: () => [warning], crashNote: () => null, agents: async () => null });
  const conn = {};
  const got: HostEvent[] = [];
  const closers: (() => void)[] = [];
  const ctx: HandlerContext = { conn, push: (e) => void got.push(e), onClose: (fn) => void closers.push(fn) };
  const tick = () => subscribers.emit({ type: "status", managerId: "m1", status: "waiting", manager });
  return { handlers, ctx, got, closers, tick };
}

describe("host dispatch", () => {
  test("status carries the current health warnings", async () => {
    const { handlers, ctx } = setup();
    expect(await handlers.status!({ managerId: "m1" }, ctx)).toMatchObject({ manager, health: [warning] });
  });

  test("unsubscribe stops live events on that connection and keeps the connection", async () => {
    const { handlers, ctx, got, tick } = setup();
    await handlers.subscribe!({ managerId: "m1" }, ctx);
    tick();
    expect(got.map((e) => e.type)).toEqual(["snapshot", "health", "status"]);
    expect(await handlers.unsubscribe!({ managerId: "m1" }, ctx)).toEqual({ subscribed: false });
    tick();
    expect(got).toHaveLength(3);
  });

  test("a closer from before an unsubscribe cannot drop a later subscription", async () => {
    const { handlers, ctx, got, closers, tick } = setup();
    await handlers.subscribe!({ managerId: "m1" }, ctx);
    await handlers.unsubscribe!({ managerId: "m1" }, ctx);
    await handlers.subscribe!({ managerId: "m1" }, ctx);
    closers[0]!();
    tick();
    expect(got.filter((e) => e.type === "status")).toHaveLength(1);
    closers[1]!();
    tick();
    expect(got.filter((e) => e.type === "status")).toHaveLength(1);
  });

  test("subscribing twice on one connection replaces the subscription: one event per tick, none after unsubscribe", async () => {
    const { handlers, ctx, got, tick } = setup();
    await handlers.subscribe!({ managerId: "m1" }, ctx);
    await handlers.subscribe!({ managerId: "m1" }, { ...ctx, push: (e) => void got.push(e) }); // a new request = a new push
    tick();
    expect(got.filter((e) => e.type === "status")).toHaveLength(1);
    await handlers.unsubscribe!({ managerId: "m1" }, ctx);
    tick();
    expect(got.filter((e) => e.type === "status")).toHaveLength(1);
  });

  test("forget drops the manager's brain state", async () => {
    const forgot: string[] = [];
    const reg = { ...registry, forget: async () => undefined } as unknown as ManagerRegistry;
    const brain = { status: () => ({}) as never, takeover: () => "", forget: (id: string) => void forgot.push(id) };
    const h = buildHandlers({ registry: reg, approvals: {} as never, subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: () => null, agents: async () => null, brain });
    expect(await h.forget!({ managerId: "m1" }, {} as HandlerContext)).toEqual({ forgotten: true });
    expect(forgot).toEqual(["m1"]);
  });

  test("approvals: pending by default, the answered history with history: true", async () => {
    const approvals = { pending: () => [{ id: "p" }], history: () => [{ id: "h2" }, { id: "h1" }] } as never;
    const h = buildHandlers({ registry, approvals, subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: () => null, agents: async () => null });
    expect(await h.approvals!({}, {} as HandlerContext)).toEqual({ items: [{ id: "p" }] } as never);
    expect(await h.approvals!({ history: true }, {} as HandlerContext)).toEqual({ items: [{ id: "h2" }, { id: "h1" }] } as never);
  });

  test("workers verbs are served: list reads the registry, control checks its args before the child", async () => {
    const workers = [{ taskId: "a1" }];
    const reg = { ...registry, workerList: () => workers, workerControl: () => null } as unknown as ManagerRegistry;
    const h = buildHandlers({ registry: reg, approvals: {} as never, subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: () => null, agents: async () => null });
    expect(await h["workers.list"]!({ managerId: "m1" }, {} as HandlerContext)).toEqual({ workers } as never);
    const both = { managerId: "m1", taskId: "a1", all: true, action: "stop", by: "loopback" } as const;
    await expect(h["workers.control"]!(both, {} as HandlerContext)).rejects.toThrow("give exactly one of taskId or all");
    await expect(h["workers.control"]!({ ...both, all: undefined }, {} as HandlerContext)).rejects.toMatchObject({ exitCode: 501 });
  });

  test("terminal verbs and the approval relay are served; a chat-mode manager's term verbs are 409", async () => {
    const reg = { ...registry, status: () => ({ manager: { id: "m1", mode: "chat" } }) } as unknown as ManagerRegistry;
    const h = buildHandlers({ registry: reg, approvals: {} as never, subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: () => null, agents: async () => null });
    for (const v of ["mode", "term.subscribe", "term.input", "term.resize", "term.keyboard", "approval.request"] as const) expect(h[v]).toBeFunction();
    expect(() => h["term.subscribe"]!({ managerId: "m1" }, {} as HandlerContext)).toThrow("not in terminal mode");
  });

  test("unsubscribe without a managerId is a 400, and without a subscription it is a no-op", async () => {
    const { handlers, ctx } = setup();
    expect(() => handlers.unsubscribe!({} as never, ctx)).toThrow("managerId must be a non-empty string");
    expect(await handlers.unsubscribe!({ managerId: "m1" }, ctx)).toEqual({ subscribed: false });
  });
});

describe("voice replies hooks", () => {
  useTempHome(); // `send` records owner orders under the app dir

  test("only a send marked owner reaches voiceOwner; owner:false and an unmarked send never flip", async () => {
    const seen: [string, string, boolean][] = [];
    const reg = { ...registry, send: async () => undefined } as unknown as ManagerRegistry;
    const h = buildHandlers({ registry: reg, approvals: {} as never, subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: () => null, agents: async () => null, voiceOwner: (id, text, dictated) => void seen.push([id, text, dictated]) });
    const send = (args: Record<string, unknown>) => h.send!({ managerId: "m1", uuid: crypto.randomUUID(), ...args } as never, {} as HandlerContext);
    await send({ text: "bacakan ya", owner: false });
    await send({ text: "voice mode" });
    await send({ text: "bacakan jawabannya", owner: true });
    await send({ text: "cek status", owner: true, dictated: true });
    expect(seen).toEqual([["m1", "bacakan jawabannya", false], ["m1", "cek status", true]]);
    await expect(send({ text: "x", owner: true, dictated: "yes" })).rejects.toThrow("dictated must be true or false");
    await expect(send({ text: "x", owner: true, aloud: "yes" })).rejects.toThrow("aloud must be true or false");
  });

  test("a voiceMode event goes to every subscriber, whichever manager it watches", () => {
    const subscribers = new Subscribers();
    const got: string[] = [];
    subscribers.add("m1", (e) => void got.push(`m1:${e.type}`));
    subscribers.add("m2", (e) => void got.push(`m2:${e.type}`));
    subscribers.emit({ type: "voiceMode", id: "v1", managerId: null, scope: "telegram", on: true, ready: false, at: 1 });
    expect(got.sort()).toEqual(["m1:voiceMode", "m2:voiceMode"]);
    got.length = 0;
    subscribers.emit({ type: "peerDirectory", id: "d1" });
    expect(got.sort()).toEqual(["m1:peerDirectory", "m2:peerDirectory"]);
  });
});
