import { describe, expect, test } from "bun:test";
import { ConnectionFailover } from "../src/host/connection.failover.ts";
import type { FailoverRegistry } from "../src/host/connection.types.ts";
import type { ManagerRecord, TurnError } from "../src/host/host.types.ts";
import { alertStillSuspended } from "../src/host/crash.cut.ts";
import { newRecord } from "../src/host/manager.spawn.ts";
import { SUSPENDED_ALERT_MIN, SuspendWatch } from "../src/host/suspend.watch.ts";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import { createNotifier } from "../src/telegram/telegram.notify.ts";
import type { OutItem } from "../src/telegram/telegram.types.ts";
import { memPort, tokenEntry, type MemPort } from "./connection.port.fixture.ts";

// Regression (fix/suspended-manager-silent): every Claude connection rate-limited after a few failovers left a manager
// with a dead turn or parked, and nothing resumed it or alerted again; the laptop resumed it by hand.

const T0 = Date.parse("2026-12-16T14:00:00Z"); // test-only clock
const MIN = 60_000;
const TOKENS = { a: "sk-unit-token-AA", b: "sk-unit-token-BB" }; // test-only

function scene(port: MemPort) {
  const clock = { t: T0 };
  const timers: { fn: () => void; at: number; live: boolean }[] = [];
  const rec: ManagerRecord = {
    id: "m0", cwd: "/p", projectKey: "k", brainKey: "k", agent: "manager", mode: "chat", pinned: true, status: "working", transcriptPath: "/t",
    createdAt: "x", lastEventAt: null, pid: 100, exit: null, restarts: [],
    conn: { id: "a", name: "A", fp: port.fp(port.entries[0]!), source: "list", at: "x" },
  };
  const calls: string[] = [];
  const turns: { ok: boolean; error?: TurnError }[] = [];
  const pending: (() => void)[] = [];
  const work = (what: string) => {
    calls.push(what);
    return new Promise<void>((res) => pending.push(() => {
      Object.assign(rec, { pid: 1, exit: null, resumeAt: undefined, conn: { ...rec.conn!, id: port.pick(new Date(clock.t)).entry?.id ?? null } }); // a send drops resumeAt
      res();
    }));
  };
  const registry: FailoverRegistry = {
    list: () => [{ ...rec }],
    stop: async (_id, reason) => (calls.push(`stop ${reason}`), Object.assign(rec, { pid: null, exit: { code: 0, signal: null, at: "x", reason } })),
    stopWhenQuiet: async () => false,
    recordExit: (_id, p) => Object.assign(rec, { note: p.note, ...(p.resumeAt ? { resumeAt: p.resumeAt } : {}) }),
    sendNote: () => work("note"),
    resendTurn: () => work("resend").then(() => true),
    lastTurnUuid: () => "turn-m0",
    childStderr: () => "",
    noteTurn: (_id, r) => void turns.push(r.ok ? { ok: true } : { ok: false, error: r.error }),
    workerControl: () => ({ workers: { list: () => [] } }) as never,
  };
  const logs: string[] = [];
  const f = new ConnectionFailover({
    registry, port, log: (l) => void logs.push(l), notify: () => {}, announce: () => {}, now: () => clock.t, random: () => 0.5,
    timers: { set: (fn, ms) => (timers.push({ fn, at: clock.t + ms, live: true }), timers.length - 1), clear: (h) => void (timers[h as number]!.live = false) },
  });
  const ev = (e: object) => f.onEvent({ type: "ev", managerId: "m0", ev: e });
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const advanceTo = async (t: number) => {
    clock.t = t;
    for (const x of timers) if (x.live && x.at <= clock.t) (x.live = false, x.fn());
    await flush();
  };
  const finishAll = async () => {
    while (pending.length) (pending.shift()!(), await flush());
  };
  return { rec, calls, turns, logs, ev, flush, advanceTo, finishAll, clock };
}

const r429 = { type: "retry", attempt: 2, max: 10, delayMs: 90_000, error: "rate_limit", status: 429 }; // over the longest stay on the same connection
const limit = (resetsAt: string) => ({ type: "rate_limit", window: "five_hour", resetsAt, rejected: true });

describe("every connection rate-limited after earlier failovers", () => {
  test("a third 429 in the same turn, with no connection usable, parks the chat for the reset instead of leaving a dead turn", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const s = scene(port);
    const resetA = new Date(T0 + 10 * MIN).toISOString();
    const resetB = new Date(T0 + 20 * MIN).toISOString();
    // 1. A rate-limited: switched to B (switch 1 of 2).
    s.ev(limit(resetA));
    s.ev(r429);
    await s.flush();
    await s.advanceTo(T0 + 3000);
    await s.finishAll();
    expect(s.rec.conn?.id).toBe("b");
    // 2. B rate-limited too: none usable, parked until A's reset (a park, not a switch: the cap does not count it).
    s.ev(limit(resetB));
    s.ev(r429);
    await s.flush();
    expect(s.calls).toEqual(["stop connection", "resend", "stop connection"]);
    // 3. A's reset passes: resumed on A.
    await s.advanceTo(T0 + 10 * MIN + 1);
    await s.advanceTo(T0 + 10 * MIN + 3001);
    await s.finishAll();
    expect(s.rec.conn?.id).toBe("a");
    // 4. A is limited again at once; B is still out until its reset. The dying child's turn_end comes before its exit.
    const before = s.calls.length;
    s.ev(r429);
    s.ev({ type: "turn_end", subtype: "error", isError: true, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: "turn-m0" });
    await s.flush();
    expect(s.calls.slice(before)).toEqual(["stop connection"]); // parked, not left with a dead turn
    expect(s.turns.at(-1)).toMatchObject({ ok: false, error: { class: "rate_limit", message: expect.stringContaining("Every Claude connection is exhausted; this chat resumes at") } });
    expect(s.rec.resumeAt).toBeDefined(); // the record shows the armed resume
    // 5. Both resets pass: the parked chat resumes by itself.
    await s.advanceTo(T0 + 40 * MIN);
    await s.advanceTo(T0 + 40 * MIN + 3001);
    await s.finishAll();
    expect(s.calls.slice(before)).toEqual(["stop connection", "note"]);
    expect(s.logs.some((l) => l.includes("connection switches this turn; leaving the error to the owner"))).toBe(false);
  });

  test("past the switch cap with a connection still usable: parked for the earliest reset, then resumed", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const s = scene(port);
    const at = (ms: number) => new Date(T0 + ms).toISOString();
    const step = async (resetsAt: string, t: number) => {
      s.ev(limit(resetsAt));
      s.ev(r429);
      await s.flush();
      await s.advanceTo(t);
      await s.finishAll();
    };
    await step(at(MIN), T0 + 3000); // A limited a minute: switch 1, to B
    await s.advanceTo(T0 + MIN + 1);
    await step(at(MIN + 20_000), T0 + MIN + 4000); // B limited 20 s, A is back: switch 2, to A
    expect(s.rec.conn?.id).toBe("a");
    await s.advanceTo(T0 + MIN + 30_000); // B is back too
    const before = s.calls.length;
    s.ev(limit(at(30 * MIN)));
    s.ev(r429); // A again: B is usable, but this turn already switched twice
    await s.flush();
    expect(s.calls.slice(before)).toEqual(["stop connection"]);
    expect(s.turns.at(-1)?.error?.message).toBe(`Claude connections failed 2 times this turn; this chat resumes at ${at(30 * MIN)}`);
    expect(s.rec.resumeAt).toBe(at(30 * MIN));
    await s.advanceTo(T0 + 30 * MIN);
    await s.advanceTo(T0 + 30 * MIN + 3001);
    await s.finishAll();
    expect(s.calls.slice(before)).toEqual(["stop connection", "note"]);
  });
});

describe("the watchdog during a long all-429 outage", () => {
  const open = (rec: ManagerRecord, alerts: string[], now: () => number) =>
    new SuspendWatch({ list: () => [rec], openTasks: () => 2, alert: (r) => void alerts.push(r.id), now });

  test("6 hours of hourly park and resume, each with its resume armed: at most one alert", () => {
    let now = T0;
    const alerts: string[] = [];
    const rec: ManagerRecord = { ...newRecord({ id: "m1", cwd: "/w", agent: "manager" }, new Date(T0)), status: "suspended", exit: null };
    const watch = open(rec, alerts, () => now);
    for (let t = 0; t <= 6 * 60; t += 5) {
      now = T0 + t * MIN;
      if (t % 60 === 0) Object.assign(rec, { exit: { code: 0, signal: null, at: new Date(now + 1000).toISOString(), reason: "connection" }, resumeAt: new Date(now + 60 * MIN).toISOString() });
      watch.tick();
    }
    expect(alerts.length).toBeLessThanOrEqual(1);
  });

  test("a resume time that passed with the chat still suspended alerts once, after the grace time", () => {
    let now = T0;
    const alerts: string[] = [];
    const rec: ManagerRecord = { ...newRecord({ id: "m1", cwd: "/w", agent: "manager" }, new Date(T0)), status: "suspended", resumeAt: new Date(T0 + 60 * MIN).toISOString(), exit: { code: 0, signal: null, at: new Date(T0).toISOString(), reason: "connection" } };
    const watch = open(rec, alerts, () => now);
    now = T0 + (60 + SUSPENDED_ALERT_MIN - 1) * MIN;
    expect(watch.tick()).toEqual([]); // armed, or not yet past the grace time after it
    now = T0 + (60 + SUSPENDED_ALERT_MIN) * MIN;
    expect(watch.tick()).toEqual(["m1"]);
    now += 3 * 60 * MIN;
    expect(watch.tick()).toEqual([]);
    expect(alerts).toEqual(["m1"]);
  });
});

describe("the watchdog and a chat parked by the connection failover", () => {
  test("suspended for a connection with open tasks past the grace time: one still-suspended alert", () => {
    let now = T0;
    const alerts: [string, number][] = [];
    const rec: ManagerRecord = { ...newRecord({ id: "m1", cwd: "/w", agent: "manager" }, new Date(T0)), status: "suspended", exit: { code: 0, signal: null, at: new Date(T0).toISOString(), reason: "connection" } };
    const watch = new SuspendWatch({ list: () => [rec], openTasks: () => 3, alert: (r, n) => void alerts.push([r.id, n]), now: () => now });
    now = T0 + (SUSPENDED_ALERT_MIN + 1) * MIN;
    expect(watch.tick()).toEqual(["m1"]);
    expect(alerts).toEqual([["m1", 3]]);
    now += 60 * MIN;
    expect(watch.tick()).toEqual([]); // one alert per episode
  });

  test("the alert reaches the owner notify, the node report and Telegram, naming the connection failover", () => {
    const rec: ManagerRecord = { ...newRecord({ id: "m1", cwd: "/w", agent: "manager" }, new Date(T0)), status: "suspended", exit: { code: 0, signal: null, at: new Date(T0).toISOString(), reason: "connection" } };
    const notified: string[] = [];
    const reports: [string, string][] = [];
    let marked: ManagerRecord["exit"] = null;
    alertStillSuspended(rec, 2, { notify: (id) => void notified.push(id), mark: (r, n) => void (marked = { ...r.exit!, stillOpen: n }), log: () => undefined, report: (t, b) => (reports.push([t, b]), true) });
    expect(notified).toEqual(["m1"]);
    expect(reports[0]![1]).toContain("the connection failover (every Claude connection rate-limited or rejected)");
    const tg: OutItem[] = [];
    const n = createNotifier({
      settings: () => ({ ...TELEGRAM_DEFAULTS }), afk: () => false, watching: () => false, inQuiet: () => false, now: () => T0, nameOf: () => "noc",
      push: (i) => (tg.push(i), true), issue: () => "n1",
    });
    n.onEvent({ type: "status", managerId: "m1", status: "suspended", manager: { ...rec, exit: marked } });
    expect(tg).toEqual([{ kind: "failed", managerId: "m1", text:"Still suspended: noc has 2 open task(s) (connection).", urgent: false, dedupe: `still:m1:${rec.exit!.at}` }]);
  });
});
