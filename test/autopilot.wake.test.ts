import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { AutopilotWake, BOOT_WAKE_MS, COOLDOWN_MS, reminderWakeText } from "../src/host/autopilot.wake.ts";
import { HOST_RESTART_NOTE } from "../src/host/crash.recovery.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import type { ChildExitHook, ManagerRegistry, UnansweredTurn } from "../src/host/manager.registry.ts";
import type { Reminder } from "../src/reminders/reminder.types.ts";

// Autopilot recovery decisions (boot wake, cool-down, reminder wake) over a fake registry and resumer, timers fired by hand.

interface Timer { fn: () => void; ms: number; live: boolean }
const T0 = Date.parse("2026-12-01T08:00:00.000Z"); // test-only clock

function rec(id: string, o: Partial<ManagerRecord> = {}): ManagerRecord {
  return {
    id, cwd: resolve(`/tmp/proj-${id}`), projectKey: `-tmp-proj-${id}`, brainKey: `-tmp-proj-${id}`, agent: "manager", mode: "chat", pinned: true,
    status: "suspended", transcriptPath: null, createdAt: new Date(T0).toISOString(), lastEventAt: null, pid: null, exit: null, restarts: [], ...o,
  };
}
const exitOf = (reason: NonNullable<ManagerRecord["exit"]>["reason"], at = T0) => ({ code: null, signal: null, at: new Date(at).toISOString(), reason });

function setup(managers: ManagerRecord[], o: { on?: boolean; paused?: (id: string) => boolean; wakeOk?: boolean; freshOk?: boolean; onFresh?: () => void } = {}) {
  const timers: Timer[] = [];
  const woke: { id: string; count: boolean }[] = [];
  const sent: { id: string; text: string; from: string }[] = [];
  const records: { kind: string; project: string | null; detail: string }[] = [];
  const logs: string[] = [];
  const hooks = { exit: [] as ((m: ManagerRecord, first?: UnansweredTurn) => void)[], cancel: [] as ((id: string) => void)[] };
  const fresh: { id: string; first?: UnansweredTurn }[] = [];
  const clock = { now: T0 };
  const state = { on: o.on ?? true };
  const registry = {
    list: () => managers.map((m) => ({ ...m })),
    send: async (id: string, text: string, _uuid: string, from: string) => void sent.push({ id, text, from }),
    onChildExit: (cb: ChildExitHook) => (hooks.exit.push((m, first) => cb(m, {} as never, { first } as never)), () => undefined),
    startFresh: async (id: string, first?: UnansweredTurn) => (fresh.push({ id, first }), o.onFresh?.(), o.freshOk ?? true),
    onResumeCancel: (cb: (id: string) => void) => (hooks.cancel.push(cb), () => undefined),
  } as unknown as ManagerRegistry;
  const wake = new AutopilotWake({
    registry, log: (l) => logs.push(l), autopilot: () => state.on, now: () => clock.now,
    resumer: { wake: async (id, _why, count) => (woke.push({ id, count }), o.wakeOk ?? true) },
    record: async (kind, project, detail) => void records.push({ kind, project, detail }),
    timers: { set: (fn, ms) => (timers.push({ fn, ms, live: true }), timers.at(-1)), clear: (h) => void ((h as Timer).live = false) },
    ...(o.paused ? { paused: o.paused } : {}),
  });
  const live = () => timers.filter((t) => t.live);
  /** Fires the pending timer of `ms` and lets its async work settle. */
  const fire = async (ms: number) => {
    const t = live().find((x) => x.ms === ms);
    expect(t).toBeDefined();
    t!.live = false;
    t!.fn();
    await Bun.sleep(5);
  };
  return { wake, timers, live, fire, woke, sent, fresh, records, logs, hooks, clock, state };
}

const restarted = (id: string, o: Partial<ManagerRecord> = {}) => rec(id, { exit: exitOf("host-restart"), note: HOST_RESTART_NOTE, ...o });

describe("boot wake", () => {
  test("30 s after boot, only host-restart managers are resumed, counted toward the loop limit, and recorded", async () => {
    const s = setup([restarted("a"), rec("b"), rec("c", { exit: exitOf("crash") })]);
    s.wake.start();
    expect(s.live().map((t) => t.ms)).toEqual([BOOT_WAKE_MS]);
    await s.fire(BOOT_WAKE_MS);
    expect(s.woke).toEqual([{ id: "a", count: true }]);
    expect(s.records).toEqual([{ kind: "recovered", project: resolve("/tmp/proj-a"), detail: "resumed manager a after a host restart" }]);
  });

  test("a resume the resumer refuses (paused, terminal, loop) records nothing", async () => {
    const s = setup([restarted("a")], { wakeOk: false });
    s.wake.start();
    await s.fire(BOOT_WAKE_MS);
    expect(s.woke).toHaveLength(1);
    expect(s.records).toEqual([]);
  });

  test("autopilot off: nobody is resumed", async () => {
    const s = setup([restarted("a")], { on: false });
    s.wake.start();
    await s.fire(BOOT_WAKE_MS);
    expect(s.woke).toEqual([]);
    expect(s.records).toEqual([]);
  });

  test("dispose clears the boot timer", () => {
    const s = setup([restarted("a")]);
    s.wake.start();
    s.wake.dispose();
    expect(s.live()).toEqual([]);
  });
});

describe("crash-loop cool-down", () => {
  test("one retry an hour after the exit, at most 3 a day, again the next day", async () => {
    const m = rec("a", { status: "exited", exit: exitOf("crash-loop") });
    const s = setup([m]);
    for (let i = 1; i <= 4; i++) {
      m.exit = exitOf("crash-loop", s.clock.now);
      s.hooks.exit.forEach((h) => h(m));
      expect(s.live().map((t) => t.ms)).toEqual([COOLDOWN_MS]);
      s.clock.now += COOLDOWN_MS;
      await s.fire(COOLDOWN_MS);
    }
    expect(s.woke).toEqual([1, 2, 3].map(() => ({ id: "a", count: false })));
    expect(s.records.map((r) => r.detail)).toEqual([1, 2, 3].map((n) => `retried manager a one hour after crash-loop (${n}/3 today)`));
    expect(s.logs.at(-1)).toContain("cool-down retries used up today (3/3)");
    s.clock.now += 24 * COOLDOWN_MS; // the next day
    m.exit = exitOf("startup-failed", s.clock.now - COOLDOWN_MS); // already an hour old: retried at once
    s.hooks.exit.forEach((h) => h(m));
    await s.fire(0);
    expect(s.woke).toHaveLength(4);
  });

  test("at boot a manager already down gets its cool-down; an owner resume cancels it; other exits get none", async () => {
    const s = setup([rec("a", { status: "exited", exit: exitOf("crash-loop") }), rec("b", { exit: exitOf("crash") })]);
    s.wake.start();
    expect(s.live().map((t) => t.ms).sort()).toEqual([BOOT_WAKE_MS, COOLDOWN_MS]);
    s.hooks.cancel.forEach((h) => h("a"));
    expect(s.live().map((t) => t.ms)).toEqual([BOOT_WAKE_MS]);
  });

  test("a newer exit since the timer was set, or autopilot off, retries nothing", async () => {
    const m = rec("a", { status: "exited", exit: exitOf("crash-loop") });
    const s = setup([m]);
    s.wake.start();
    m.exit = exitOf("crash-loop", T0 + 1000);
    await s.fire(COOLDOWN_MS);
    s.state.on = false;
    s.hooks.exit.forEach((h) => h(m));
    await s.fire(COOLDOWN_MS + 1000);
    expect(s.woke).toEqual([]);
    expect(s.records).toEqual([]);
  });
});

describe("missing transcript", () => {
  const down = (o: Partial<ManagerRecord> = {}) => rec("a", { status: "exited", exit: exitOf("missing-transcript"), ...o });
  const first = { text: "owner words", app: false };

  test("a resume that found no conversation starts a fresh session with the dead child's turn, and is recorded", async () => {
    const s = setup([down()]);
    s.hooks.exit.forEach((h) => h(down(), first));
    await Bun.sleep(5);
    expect(s.fresh).toEqual([{ id: "a", first }]);
    expect(s.records).toEqual([{ kind: "recovered", project: resolve("/tmp/proj-a"), detail: expect.stringContaining("its pending message was delivered") }]);
  });

  test("autopilot off, a terminal, a budget pause, a running child or another exit reason change nothing", async () => {
    const s = setup([down({ id: "t", mode: "terminal" }), down({ id: "p" }), down({ id: "r", pid: 7 }), rec("c", { exit: exitOf("crash") })], { paused: (id) => id === "p" });
    for (const id of ["t", "p", "r", "c"]) s.hooks.exit.forEach((h) => h(rec(id), first));
    s.state.on = false;
    s.hooks.exit.forEach((h) => h(down(), first));
    await Bun.sleep(5);
    expect(s.fresh).toEqual([]);
    expect(s.records).toEqual([]);
  });

  test("at most 3 fresh starts a day per manager; a refused one (it has a transcript after all) is not recorded", async () => {
    const s = setup([down()]);
    for (let i = 0; i < 4; i++) s.hooks.exit.forEach((h) => h(down(), first));
    await Bun.sleep(5);
    expect(s.fresh).toHaveLength(3);
    expect(s.logs.some((l) => l.includes("fresh starts used up today (3/3)"))).toBe(true);
    const refused = setup([down()], { freshOk: false });
    refused.hooks.exit.forEach((h) => h(down()));
    await Bun.sleep(5);
    expect(refused.records).toEqual([]);
  });

  test("a refused or failed start gives its daily slot back, and a refusal that drops a pending turn is logged with the id", async () => {
    const s = setup([down()], { freshOk: false });
    for (let i = 0; i < 5; i++) {
      s.hooks.exit.forEach((h) => h(down(), first));
      await Bun.sleep(2);
    }
    expect(s.fresh).toHaveLength(5); // five refusals, none used up the 3 a day
    expect(s.logs.filter((l) => l.includes("manager a: autopilot fresh start refused; its pending message was not redelivered"))).toHaveLength(5);
    expect(s.logs.some((l) => l.includes("used up today"))).toBe(false);
    const ok = setup([down()]);
    for (let i = 0; i < 3; i++) ok.hooks.exit.forEach((h) => h(down(), first));
    await Bun.sleep(5);
    expect(ok.fresh).toHaveLength(3);
    expect(ok.records).toHaveLength(3);
  });

  test("a refusal because the owner's own send already started a child says so; no pending turn, no log", async () => {
    const m = down();
    const s = setup([m], { freshOk: false, onFresh: () => void (m.pid = 9) });
    s.hooks.exit.forEach((h) => h(down(), first));
    await Bun.sleep(5);
    expect(s.logs.some((l) => l.includes("manager a:") && l.includes("a child is already running, probably started by the owner's own send"))).toBe(true);
    const quiet = setup([down()], { freshOk: false });
    quiet.hooks.exit.forEach((h) => h(down()));
    await Bun.sleep(5);
    expect(quiet.logs).toEqual([]);
  });

  test("a manager already left on it at boot gets a fresh session when the boot wake runs", async () => {
    const s = setup([down(), down({ id: "u", pinned: false })]);
    s.wake.start();
    await s.fire(BOOT_WAKE_MS);
    expect(s.fresh).toEqual([{ id: "a", first: undefined }]);
  });
});

describe("reminder wake", () => {
  const due = (o: Partial<Reminder>): Reminder => ({
    id: "r1", text: "ship it", due: new Date(T0).toISOString(), scope: "project", author: "owner", status: "open",
    createdAt: new Date(T0).toISOString(), updatedAt: new Date(T0).toISOString(), ...o,
  });

  test("a project reminder wakes its suspended pinned chat manager with an app turn; a global one wakes nobody", async () => {
    const s = setup([rec("a"), rec("b", { pinned: false, cwd: resolve("/tmp/proj-a") })]);
    const r = due({ project: resolve("/tmp/proj-a") });
    await s.wake.reminders([r, due({ id: "r2", scope: "global" })]);
    expect(s.sent).toEqual([{ id: "a", text: reminderWakeText(r), from: "app" }]);
    expect(s.sent[0]!.text).toBe("[claude-manager] Reminder r1 is due: ship it");
    expect(s.records).toEqual([{ kind: "recovered", project: resolve("/tmp/proj-a"), detail: "woke manager a for due reminder r1" }]);
  });

  test("terminal-mode, running, budget-paused managers and autopilot off: no wake", async () => {
    const r = (p: string) => due({ project: p });
    const s = setup([rec("t", { mode: "terminal" }), rec("w", { status: "working", pid: 42 }), rec("p")], { paused: (id) => id === "p" });
    await s.wake.reminders([r(resolve("/tmp/proj-t")), r(resolve("/tmp/proj-w")), r(resolve("/tmp/proj-p"))]);
    expect(s.sent).toEqual([]);
    const off = setup([rec("a")], { on: false });
    await off.wake.reminders([r(resolve("/tmp/proj-a"))]);
    expect(off.sent).toEqual([]);
    expect([...s.records, ...off.records]).toEqual([]);
  });
});
