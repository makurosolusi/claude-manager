import { describe, expect, test } from "bun:test";
import { managersShowText } from "../src/control/ops.text.ts";
import type { Exit } from "../src/host/chat.process.ts";
import { cutError, cutNote, cutRule } from "../src/host/crash.cut.ts";
import { classify } from "../src/host/crash.recovery.ts";
import { buildHandlers, Subscribers } from "../src/host/host.dispatch.ts";
import type { HandlerContext } from "../src/host/host.socket.ts";
import type { CutBy, ExitReason, ManagerRecord } from "../src/host/host.types.ts";
import type { ManagerRegistry } from "../src/host/manager.registry.ts";
import { applyEvent, exitRecord } from "../src/host/manager.spawn.ts";
import type { LiveChild } from "../src/host/manager.types.ts";
import { managersLine, managerTurns } from "../src/nodes/nodes.managers.ts";

// Who interrupted a turn decides how its exit is filed: only the owner's own interrupt or stop is `owner`.

const AT = new Date("2026-12-14T09:30:00.000Z"); // test-only
const exitOf = (reason: Exit["reason"]): Exit => ({ code: null, signal: "SIGINT", reason, stderrTail: "" });
const CTX = { turnRunning: true, openCalls: [], pendingApprovals: 0 };

describe("classify: each interrupt source", () => {
  test.each<[CutBy | undefined, ExitReason]>([
    [{ by: "owner" }, "owner"],
    [{ by: "budget", rule: "the budget guard (runaway)" }, "budget"],
    [{ by: "send-now" }, "cut"],
    [{ by: "host" }, "cut"],
    [{ by: "restart" }, "cut"],
    [undefined, "cut"], // nobody recorded: never assumed to be a person
  ])("an interrupt by %p is %s", (cut, want) => {
    expect(classify(exitOf("interrupted"), { ...CTX, ...(cut ? { cut } : {}) })).toBe(want);
  });

  test("a host stop keeps its own reason; a stop with none recorded is the owner's", () => {
    expect(classify(exitOf("stopped"), { ...CTX, stopReason: "budget" })).toBe("budget");
    expect(classify(exitOf("stopped"), { ...CTX, stopReason: "restart" })).toBe("restart");
    expect(classify(exitOf("stopped"), CTX)).toBe("owner");
  });
});

describe("exitRecord: each source", () => {
  test.each<[CutBy, ExitReason]>([
    [{ by: "owner" }, "owner"],
    [{ by: "budget", rule: "the budget guard (runaway)" }, "budget"],
    [{ by: "send-now" }, "cut"],
    [{ by: "host" }, "cut"],
  ])("the SIGINT fallback after an interrupt by %p suspends as %s and keeps who did it", (cut, want) => {
    const r = exitRecord(exitOf("interrupted"), null, AT, cut);
    expect(r.status).toBe("suspended");
    expect(r.record).toMatchObject({ reason: want, cut, at: AT.toISOString() });
  });

  test("our own stop wins over the interrupt and carries it; a crash carries no stale interrupt", () => {
    expect(exitRecord(exitOf("stopped"), "budget", AT, { by: "budget" }).record).toMatchObject({ reason: "budget", cut: { by: "budget" } });
    expect(exitRecord(exitOf("stopped"), "restart", AT).record.reason).toBe("restart");
    const crash = exitRecord({ ...exitOf("crash"), code: 1, signal: null }, null, AT, { by: "owner" });
    expect(crash.status).toBe("exited");
    expect(crash.record).not.toHaveProperty("cut");
  });
});

describe("clearing the recorded interrupt", () => {
  const started = { type: "lifecycle", commandUuid: "u1", state: "started" } as const;
  const liveWith = (signalled: boolean) => ({ turnOpen: false, interruptBy: { by: "owner" }, child: { signalled } }) as unknown as LiveChild;
  const rec = () => ({ id: "m1" }) as ManagerRecord;

  test("a new turn starting on the child clears it", () => {
    const live = liveWith(false);
    applyEvent(rec(), live, started, AT, { log: () => undefined, find: () => null });
    expect(live.turnOpen).toBe(true);
    expect(live.interruptBy).toBeUndefined();
  });

  test("not on a child the SIGINT fallback is ending: the owner's interrupt stays the owner's", () => {
    const live = liveWith(true);
    applyEvent(rec(), live, started, AT, { log: () => undefined, find: () => null });
    expect(live.interruptBy).toEqual({ by: "owner" });
    expect(exitRecord(exitOf("interrupted"), null, AT, live.interruptBy).record.reason).toBe("owner");
  });
});

describe("the marker says a rule or a person", () => {
  test("rule, note and error", () => {
    const budget = { reason: "budget" as const, cut: { by: "budget" as const, rule: "the budget guard (runaway)" }, at: AT.toISOString() };
    expect(cutRule(budget)).toBe("the budget guard (runaway)");
    expect(cutRule({ reason: "cut", cut: { by: "send-now" } })).toBe(`a new message sent with "now"`);
    expect(cutRule({ reason: "budget" })).toBe("the budget guard");
    expect(cutRule({ reason: "owner", cut: { by: "owner" } })).toBe("the owner (a person)");
    expect(cutNote(budget)).toStartWith("[claude-manager] No person rejected this. The budget guard (runaway) stopped your turn");
    expect(cutNote(budget)).toEndWith("continue the task you were on.");
    // After a send-now the owner's queued message is the new instruction.
    expect(cutNote({ reason: "cut", cut: { by: "send-now" } })).toEndWith("follow the owner's new message sent with this interrupt, not the task you were on.");
    expect(cutError(budget)).toEqual({ class: "interrupted", message: "suspended mid-work by the budget guard (runaway); no person rejected it", at: AT.toISOString() });
  });
});

describe("suspended since", () => {
  const exit = { code: null, signal: "SIGINT", at: AT.toISOString(), reason: "cut" as const };
  const manager = { id: "m1", status: "suspended", exit } as ManagerRecord;
  const registry = { status: () => ({ manager, events: [], openCalls: [], approvals: [] }), list: () => [manager], waitingOn: () => null } as unknown as ManagerRegistry;
  const handlers = buildHandlers({ registry, approvals: {} as never, subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: () => null, agents: async () => null });

  test("the status verb (managers show JSON) and the list verb carry it; a running manager has none", async () => {
    const shown = (await handlers.status!({ managerId: "m1" }, {} as HandlerContext)) as { manager: ManagerRecord };
    expect(shown.manager.suspendedSince).toBe(AT.toISOString());
    const listed = (await handlers.list!({}, {} as HandlerContext)) as { managers: ManagerRecord[] };
    expect(listed.managers[0]!.suspendedSince).toBe(AT.toISOString());
    const working = { ...manager, status: "working" } as ManagerRecord;
    const reg2 = { ...registry, status: () => ({ manager: working, events: [], openCalls: [], approvals: [] }) } as unknown as ManagerRegistry;
    const h2 = buildHandlers({ registry: reg2, approvals: {} as never, subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: () => null, agents: async () => null });
    expect(((await h2.status!({ managerId: "m1" }, {} as HandlerContext)) as { manager: ManagerRecord }).manager.suspendedSince).toBeNull();
  });

  test("managers show prints it first, with the reason", () => {
    const text = managersShowText({ manager: { id: "m1", suspendedSince: AT.toISOString(), exit } });
    expect(text.split("\n")[0]).toBe(`Suspended since ${AT.toISOString()} (cut)`);
  });

  test("nodes status names the interrupted manager and since when", () => {
    const rec = { ...manager, name: "noc", lastTurnOk: false, lastError: cutError({ ...exit, cut: { by: "send-now" } }), suspendedSince: AT.toISOString() } as ManagerRecord;
    const turns = managerTurns([rec]);
    expect(turns[0]!.suspendedSince).toBe(AT.toISOString());
    expect(managersLine(turns)).toBe(`Managers: 1 · last turn failed: noc (interrupted, suspended since ${AT.toISOString()})`);
  });
});
