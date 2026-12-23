import { describe, expect, test } from "bun:test";
import { budgetHealth, checkState, HostBudget } from "../src/host/host.budget.ts";
import { buildHandlers, Subscribers } from "../src/host/host.dispatch.ts";
import type { HandlerContext } from "../src/host/host.socket.ts";
import type { BudgetLevel, BudgetState, CutBy, HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import type { ManagerRegistry } from "../src/host/manager.registry.ts";
import type { ModState } from "../src/mod/mod.state.ts";
import { withHealthLinks } from "../src/server/managers.service.ts";
import { managerStatus } from "../src/web/lib/managers.status.ts";
import { pausedNote } from "../src/web/lib/workspace.model.ts";

const TIERS = { basic: "b", work: "w", think: "t" }; // test-only

const AT = "2026-11-29T10:00:00.000Z"; // test-only: when every pushed state was computed
const NOW = new Date("2026-11-29T10:01:00.000Z"); // test-only

/** `busy` = managers that are not quiet (an open turn, a running worker, a pending approval): the registry's `quietChild`. */
function setup(records: Partial<ManagerRecord>[], now = () => NOW) {
  const recs = records.map((r) => ({ pid: 123, status: "waiting", model: undefined, ...r }) as ManagerRecord);
  const calls: string[] = [];
  const events: HostEvent[] = [];
  const mods: ModState[] = [];
  const busy = new Set<string>();
  const stop = async (id: string, reason?: string) => {
    calls.push(`stop ${id} ${reason}`);
    recs.find((r) => r.id === id)!.pid = null;
    return {} as ManagerRecord;
  };
  const quietChild = (id: string) => !busy.has(id) && recs.some((r) => r.id === id && r.pid !== null);
  const reg = {
    list: () => recs.map((r) => ({ ...r })),
    interrupt: async (id: string, cut: CutBy) => void calls.push(`interrupt ${id} by ${cut.by}`),
    stop, quietChild,
    stopWhenQuiet: async (id: string, reason: string) => quietChild(id) && (await stop(id, reason), true),
    recordExit: (id: string, patch: { exit: ManagerRecord["exit"] }) => Object.assign(recs.find((r) => r.id === id)!, patch),
  };
  const told: string[] = [];
  const budget = new HostBudget({
    reg, log: () => undefined, onEvent: (e) => void events.push(e), writeModState: (s) => void mods.push(s),
    modBase: () => ({ routing: "auto", planGuard: true, tiers: TIERS }), now, onPause: (rec) => void told.push(`${rec.id}:${budgetHealth(rec, budget.paused(rec.id)).length}`),
  });
  return { recs, calls, events, mods, budget, busy, told };
}

const NO_REG = { recordExit: () => ({}) as ManagerRecord, list: () => [], stop: async () => ({}) as ManagerRecord, interrupt: async () => undefined, quietChild: () => false, stopWhenQuiet: async () => false };

const state = (level: BudgetLevel, perManager: BudgetState["perManager"] = {}, spent = 10, limit = 20): BudgetState =>
  ({ level, spentTodayUsd: spent, limitTodayUsd: limit, perManager, at: AT });
const entry = (level: BudgetLevel, spentTodayUsd = 1, limitTodayUsd?: number) => ({ level, spentTodayUsd, ...(limitTodayUsd ? { limitTodayUsd } : {}) });
const settle = () => Bun.sleep(5);

describe("HostBudget.apply", () => {
  test("ok: broadcasts the state; the mod state never turns saver on and drops no prompts", () => {
    const s = setup([{ id: "a", model: "sonnet" }, { id: "b" }]);
    const st = state("ok", { a: entry("ok"), b: entry("ok") });
    s.budget.apply(st);
    expect(s.events).toEqual([{ type: "budget", state: st }]);
    expect(s.mods.at(-1)).toMatchObject({
      version: 1, routing: "auto", planGuard: true, tiers: TIERS, spentTodayUsd: 10, limitTodayUsd: 20,
      perManager: { a: { dropPrompts: false, model: "sonnet", spentTodayUsd: 1 }, b: { dropPrompts: false } },
    });
    expect(s.calls).toEqual([]);
  });

  test("paused while idle: stopped now with reason budget, and prompts dropped in the mod state", async () => {
    const s = setup([{ id: "a", status: "waiting" }]);
    s.budget.apply(state("paused", { a: entry("paused") }));
    await settle();
    expect(s.calls).toEqual(["stop a budget"]);
    expect(s.mods.at(-1)!.perManager.a).toMatchObject({ dropPrompts: true });
  });

  test("paused while working: stopped once quiet, not before", async () => {
    const s = setup([{ id: "a", status: "working" }]);
    s.busy.add("a");
    s.budget.apply(state("paused", { a: entry("paused") }));
    s.budget.apply(state("paused", { a: entry("paused") })); // a repeated state changes nothing
    s.budget.onEvent({ type: "ev", managerId: "a", ev: { type: "message" } });
    await settle();
    expect(s.calls).toEqual([]);
    s.busy.delete("a");
    s.budget.onEvent({ type: "ev", managerId: "a", ev: { type: "turn_end" } });
    s.budget.onEvent({ type: "status", managerId: "a", status: "waiting", manager: s.recs[0]! });
    await settle();
    expect(s.calls).toEqual(["stop a budget"]);
  });

  test("a background worker still running after turn_end: no stop until it finishes (event or next push)", async () => {
    const s = setup([{ id: "a", status: "working" }, { id: "b", status: "working" }]);
    s.busy.add("a").add("b");
    s.budget.apply(state("paused", { a: entry("paused"), b: entry("paused") }));
    s.budget.onEvent({ type: "ev", managerId: "a", ev: { type: "turn_end", subtype: "success" } }); // worker still busy
    await settle();
    expect(s.calls).toEqual([]);
    s.busy.delete("a"); // the worker's task ended
    s.budget.onEvent({ type: "ev", managerId: "a", ev: { type: "task", phase: "notification" } });
    s.busy.delete("b"); // b's worker ended silently: the next push catches it
    await settle();
    expect(s.calls).toEqual(["stop a budget"]);
    s.budget.apply(state("paused", { a: entry("paused"), b: entry("paused") }));
    await settle();
    expect(s.calls).toEqual(["stop a budget", "stop b budget"]);
  });

  test("an override back to ok cancels the pending stop", async () => {
    const s = setup([{ id: "b", status: "working" }]);
    s.busy.add("b");
    s.budget.apply(state("paused", { b: entry("paused") }));
    s.budget.apply(state("ok", { b: entry("ok") }));
    s.busy.delete("b");
    s.budget.onEvent({ type: "ev", managerId: "b", ev: { type: "turn_end" } });
    await settle();
    expect(s.calls).toEqual([]);
  });

  test("an owner policy answer to a paused manager runs its one turn, then the manager stops again", async () => {
    // The answer skips the gate; the respawned child is busy with that turn (deliver holds the lock from spawn to send).
    const s = setup([{ id: "a", pid: null, status: "suspended" }]);
    s.budget.apply(state("paused", { a: entry("paused") }));
    s.recs[0]!.pid = 7;
    s.busy.add("a");
    s.budget.onEvent({ type: "status", managerId: "a", status: "working", manager: s.recs[0]! });
    await settle();
    expect(s.calls).toEqual([]);
    s.busy.delete("a");
    s.budget.onEvent({ type: "ev", managerId: "a", ev: { type: "turn_end", subtype: "success" } });
    await settle();
    expect(s.calls).toEqual(["stop a budget"]);
  });

  test("a turn ended by the --max-budget-usd cap stops the child at once, whatever the level", async () => {
    const s = setup([{ id: "a", status: "working" }]);
    s.busy.add("a");
    s.budget.apply(state("ok", { a: entry("ok") }));
    s.budget.onEvent({ type: "ev", managerId: "a", ev: { type: "turn_end", subtype: "success" } });
    s.budget.onEvent({ type: "ev", managerId: "a", ev: { type: "turn_end", subtype: "error_max_budget_usd" } });
    await settle();
    expect(s.calls).toEqual(["stop a budget"]);
  });

  test("a state pushed before today's local midnight is stale: ok, no gate, no limit (dashboard down overnight)", async () => {
    const day = new Date(2026, 10, 30, 9, 0); // local 09:00 the next day
    const s = setup([{ id: "a" }], () => day);
    s.budget.apply({ ...state("paused", { a: entry("paused", 6, 5) }, 25, 20), at: new Date(2026, 10, 29, 23, 0).toISOString() });
    await settle();
    expect(s.budget.level("a")).toBe("ok");
    expect(() => s.budget.gate("a", "send")).not.toThrow();
    expect(s.budget.remainingUsd("a")).toBeNull();
    expect(s.calls).toEqual([]);
    expect(s.mods.at(-1)!.perManager.a).toMatchObject({ dropPrompts: false });
    s.budget.apply({ ...state("paused", { a: entry("paused", 6, 5) }, 25, 20), at: new Date(2026, 10, 30, 0, 5).toISOString() });
    expect(s.budget.level("a")).toBe("paused");
  });

  test("runaway: interrupts at once, then stops with reason budget; a suspended manager is left alone", async () => {
    const s = setup([{ id: "a", status: "working" }, { id: "z", pid: null, status: "suspended" }]);
    s.busy.add("a"); // runaway doesn't wait for quiet
    s.budget.apply(state("runaway", { a: entry("runaway"), z: entry("runaway") }));
    s.budget.apply(state("runaway", { a: entry("runaway"), z: entry("runaway") }));
    await settle();
    expect(s.calls).toEqual(["interrupt a by budget", "stop a budget"]);
  });

  test("runaway on a chat at rest: stopped, with no interrupt that would tell its finished work as cut", async () => {
    const s = setup([{ id: "a" }]);
    s.budget.apply(state("runaway", { a: entry("runaway") }));
    await settle();
    expect(s.calls).toEqual(["stop a budget"]);
  });

  test("a manager missing from perManager falls back to the global daily level", async () => {
    const s = setup([{ id: "new" }]);
    s.budget.apply(state("paused", {}, 21, 20));
    await settle();
    expect(s.calls).toEqual(["stop new budget"]);
  });

  test("every manager gets perManager.model: its own pick, else the role default as a full id (plan guard, PLAN/14 S4)", () => {
    const s = setup([{ id: "a", model: "haiku" }, { id: "b" }]);
    s.budget.writeMod();
    expect(s.mods.at(-1)!.perManager).toMatchObject({ a: { model: "haiku" }, b: { model: TIERS.think } });
    const custom = new HostBudget({
      reg: { ...NO_REG, list: () => [{ id: "c", agent: "helper" } as ManagerRecord] },
      log: () => undefined, onEvent: () => undefined, writeModState: (m) => void s.mods.push(m),
      modBase: () => ({ routing: "auto", planGuard: true, tiers: TIERS }), defaultModel: (rec, tiers) => `${rec.agent}:${tiers.work}`,
    });
    custom.writeMod();
    expect(s.mods.at(-1)!.perManager.c?.model).toBe("helper:w");
  });

  test("a status with a new manager or a changed model rewrites the mod state; other statuses don't", () => {
    const s = setup([{ id: "a" }]);
    s.budget.writeMod();
    const writes = () => s.mods.length;
    const before = writes();
    s.budget.onEvent({ type: "status", managerId: "a", status: "working", manager: s.recs[0]! });
    expect(writes()).toBe(before);
    s.recs[0]!.model = "sonnet";
    s.budget.onEvent({ type: "status", managerId: "a", status: "waiting", manager: { ...s.recs[0]! } });
    expect(writes()).toBe(before + 1);
    expect(s.mods.at(-1)!.perManager.a?.model).toBe("sonnet");
    s.recs.push({ id: "n", pid: 1, status: "waiting" } as ManagerRecord);
    s.budget.onEvent({ type: "status", managerId: "n", status: "waiting", manager: s.recs[1]! });
    expect(s.mods.at(-1)!.perManager.n?.model).toBe(TIERS.think);
  });

  test("a failing mod state write is logged, not thrown", () => {
    const lines: string[] = [];
    const b = new HostBudget({
      reg: NO_REG, log: (l) => void lines.push(l),
      onEvent: () => undefined, writeModState: () => { throw new Error("disk full"); }, modBase: () => ({ routing: "auto", planGuard: true, tiers: TIERS }),
    });
    b.apply(state("ok"));
    expect(lines).toEqual(["budget: writing the mod state failed: disk full"]);
  });
});

describe("HostBudget.gate and remainingUsd", () => {
  test("remainingUsd: a manager's own limit counts without a global one", () => {
    const s = setup([{ id: "a" }, { id: "b" }]);
    s.budget.apply(state("ok", { a: entry("ok", 2, 4), b: entry("ok", 2) }, 10, 0));
    expect([s.budget.remainingUsd("a"), s.budget.remainingUsd("b")]).toEqual([4, null]);
  });

  test("no state yet: no gate, no limit", () => {
    const s = setup([{ id: "a" }]);
    expect(() => s.budget.gate("a", "send")).not.toThrow();
    expect(s.budget.remainingUsd("a")).toBeNull();
    expect(s.budget.level("a")).toBe("ok");
  });

  test("409 at paused and runaway with the spend, never at ok; the per-manager figures when they govern", () => {
    const s = setup([{ id: "a" }, { id: "b" }]);
    s.budget.apply(state("paused", { a: entry("paused", 6, 5), b: entry("ok", 1) }, 17, 20));
    expect(() => s.budget.gate("a", "send")).toThrow("budget paused for today: $6.00 of $5.00. Add +$5 in the dashboard or run claude-manager budget add");
    expect(() => s.budget.gate("a", "send")).toThrow(expect.objectContaining({ reason: "conflict" }));
    expect(() => s.budget.gate("b", "send")).not.toThrow();
    expect(() => s.budget.gate(null, "start")).not.toThrow();
    s.budget.apply(state("runaway", {}, 31, 20));
    expect(() => s.budget.gate(null, "start")).toThrow("budget paused for today: $31.00 of $20.00");
  });

  test("remainingUsd: up to the runaway ratio, the tighter of global and own, never below 0; a 0 limit means off", () => {
    const s = setup([]);
    s.budget.apply(state("ok", { a: entry("ok", 2, 4), b: entry("ok", 1) }, 10, 20));
    expect(s.budget.remainingUsd("a")).toBe(4);
    expect(s.budget.remainingUsd("b")).toBe(20);
    s.budget.apply(state("runaway", {}, 40, 20));
    expect(s.budget.remainingUsd("b")).toBe(0);
    s.budget.apply(state("ok", {}, 40, 0));
    expect(s.budget.remainingUsd("b")).toBeNull();
  });
});

describe("budget verbs in dispatch", () => {
  const manager = { id: "a", cwd: "/p", agent: "manager", pinned: false } as ManagerRecord;
  function handlers() {
    const s = setup([{ id: "a" }]);
    const sent: string[] = [];
    const registry = {
      status: () => ({ manager }), send: async (_id: string, text: string) => void sent.push(text), start: async () => manager,
      resume: async () => manager, list: () => [],
    } as unknown as ManagerRegistry;
    const h = buildHandlers({ registry, approvals: {} as never, subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: () => null, agents: async () => null, budget: s.budget });
    return { s, h, sent, ctx: {} as HandlerContext };
  }

  test("budget.state applies a valid state and 400s a malformed one; model is served", async () => {
    const { s, h, ctx } = handlers();
    expect(await h["budget.state"]!({ state: state("ok") }, ctx)).toEqual({ accepted: true });
    expect(s.budget.current()?.level).toBe("ok");
    expect(() => h["budget.state"]!({ state: { level: "broke" } } as never, ctx)).toThrow("state: level must be ok, paused or runaway");
    expect(h.model).toBeFunction();
  });

  test("start passes model to the registry; a non-string model is a 400", async () => {
    const starts: unknown[] = [];
    const registry = { start: async (o: unknown) => (starts.push(o), manager), takeRoomNote: () => null } as unknown as ManagerRegistry;
    const h = buildHandlers({ registry, approvals: {} as never, subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: () => null, agents: async () => null });
    await h.start!({ cwd: "/p", model: "haiku" }, {} as HandlerContext);
    await h.start!({ cwd: "/p" }, {} as HandlerContext);
    expect(starts).toEqual([{ cwd: "/p", separate: false, model: "haiku", prompt: undefined, agent: undefined, ownerTry: false }, { cwd: "/p", separate: false, model: undefined, prompt: undefined, agent: undefined, ownerTry: false }]);
    expect(() => h.start!({ cwd: "/p", model: 5 } as never, {} as HandlerContext)).toThrow("model must be a non-empty string");
  });

  test("send, start, recover and continue get 409 while paused, and pass again once the state is ok",async () => {
    const { s, h, sent, ctx } = handlers();
    s.budget.apply(state("paused", { a: entry("paused") }, 20, 20));
    await expect(h.send!({ managerId: "a", text: "hi", uuid: "u" }, ctx)).rejects.toMatchObject({ reason: "conflict" });
    expect(() => h.start!({ cwd: "/p" }, ctx)).toThrow("budget paused for today");
    await expect(h.recover!({ managerId: "a", how: "resume" }, ctx)).rejects.toThrow("budget paused for today");
    await expect(h.continue!({ sessionId: "a", mode: "resume" }, ctx)).rejects.toThrow("budget paused for today");
    expect(sent).toEqual([]);
    s.budget.apply(state("ok"));
    expect(await h.send!({ managerId: "a", text: "hi", uuid: "u" }, ctx)).toEqual({ accepted: true });
    expect(sent).toEqual(["hi"]);
  });
});

test("checkState rejects a malformed perManager entry", () => {
  expect(() => checkState({ ...state("ok"), perManager: { a: { level: "ok" } } })).toThrow("state: perManager.a is malformed");
});

describe("'Paused by budget' ends with the pause (X14)", () => {
  const exit = { code: 0, signal: null, at: AT, reason: "budget" as const };
  const stopped = () => setup([{ id: "a", pid: null, status: "suspended", exit }, { id: "b", pid: null, status: "suspended", exit: { ...exit, reason: "owner" } }]);
  const shows = (s: ReturnType<typeof setup>) => budgetHealth(s.recs[0]!, s.budget.paused("a")).length === 1;

  test("a new day ends it without a push: the health at once, the record at the next refresh, once", () => {
    let now = NOW;
    const recs = stopped().recs;
    const s = setup(recs, () => now);
    s.budget.apply(state("paused", {}, 20, 20));
    expect(shows(s)).toBe(true);
    now = new Date(NOW.getTime() + 24 * 3_600_000);
    expect(shows(s)).toBe(false);
    expect(s.recs[0]!.exit?.lifted).toBeUndefined();
    s.budget.refresh();
    s.budget.refresh();
    expect(s.recs[0]!.exit?.lifted).toBe(true);
    expect(s.told).toEqual(["a:0"]);
  });

  test("raised or switched off: it goes at once, pages are told, and the chat stays suspended until the owner acts", async () => {
    for (const lifted of [state("ok", {}, 20, 50), state("ok", {}, 20, 0)]) { // raised; off (sent as limit 0)
      const s = stopped();
      s.budget.apply(state("paused", {}, 20, 20));
      expect(shows(s)).toBe(true);
      s.budget.apply(lifted);
      expect(shows(s)).toBe(false);
      expect(s.told).toEqual(["a:0"]);
      await settle();
      expect(s.calls).toEqual([]);
      expect(s.recs[0]).toMatchObject({ status: "suspended", pid: null, exit: { reason: "budget", at: AT } });
      expect(s.recs[1]!.exit).toEqual({ ...exit, reason: "owner" });
      expect(pausedNote(s.recs[0]!, false)).toBeNull(); // it was at rest: nothing of the pause stays in the chat
      expect(managerStatus(s.recs[0]!, NOW.getTime()).reason).toContain("The budget pause is over.");
      s.budget.apply(lifted); // the next tick changes nothing more
      expect(s.told).toEqual(["a:0"]);
    }
  });

  test("paused again before it was woken: it says so again; its own limit counts, not only the global one", () => {
    const s = stopped();
    s.budget.apply(state("ok"));
    expect(shows(s)).toBe(false);
    s.budget.apply(state("ok", { a: entry("paused", 5, 5) }));
    expect(shows(s)).toBe(true);
    expect(s.recs[0]!.exit).toEqual(exit);
    expect(s.told).toEqual(["a:0", "a:1"]);
    expect(pausedNote(s.recs[0]!, false)).toBeNull();
  });
});

test("budgetHealth: 'Paused by budget' with the budget page action, only for a budget exit", () => {
  const exit = { code: 0, signal: null, at: "x", reason: "budget" as const };
  expect(budgetHealth({ exit } as ManagerRecord, false)).toEqual([]);
  expect(budgetHealth({ exit } as ManagerRecord, true)).toEqual([
    { code: "budget-paused", severity: "warn", message: "Paused by budget", primaryAction: { label: "Open budget", verb: "budget.page", args: {} } },
  ]);
  expect(budgetHealth({ exit: { ...exit, reason: "owner" } } as ManagerRecord, true)).toEqual([]);
  expect(withHealthLinks(budgetHealth({ exit } as ManagerRecord, true))[0]).toMatchObject({ link: { href: "#/settings/budget" } });
});
