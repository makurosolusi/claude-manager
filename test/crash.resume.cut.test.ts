import { describe, expect, test } from "bun:test";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import type { Exit } from "../src/host/chat.process.ts";
import { Ring } from "../src/host/chat.ring.ts";
import type { TurnError } from "../src/host/connection.types.ts";
import { CrashResumer, CUT_RESUME_DELAY_MS, CUT_SETTLE_MS } from "../src/host/crash.resume.ts";
import type { CutBy, ManagerRecord } from "../src/host/host.types.ts";
import type { ChildExitHook, ExitInfo, ManagerRegistry } from "../src/host/manager.registry.ts";
import { exitRecord, newRecord } from "../src/host/manager.spawn.ts";
import type { NotifyKind } from "../src/host/notify.ts";

// A manager suspended mid-work by something other than its owner (crash.resume.ts `onCut`), over a fake registry and
// timers fired by hand: lastError, the host note, the alert and node report, and one automatic resume when unattended.

const T0 = Date.parse("2026-12-14T09:00:00.000Z"); // test-only clock
interface Timer { fn: () => void; ms: number; live: boolean }

function setup(o: { unattended?: boolean; paused?: boolean; sendFails?: boolean } = {}) {
  const rec: ManagerRecord = { ...newRecord({ id: "m1", cwd: "/w", agent: "manager" }, new Date(T0)), pinned: true, status: "working", pid: 42 };
  const exits: ChildExitHook[] = [];
  const turns: ({ ok: true } | { ok: false; error: TurnError })[] = [];
  const sends: string[] = [];
  const notes: string[] = [];
  /** The registry's cancel hooks: it runs them on every send, resume, stop, forget and unpin. */
  const cancels: ((id: string) => void)[] = [];
  const reg = {
    onChildExit: (cb: ChildExitHook) => void exits.push(cb),
    onResumeCancel: (cb: (id: string) => void) => void cancels.push(cb),
    list: () => [{ ...rec }],
    noteTurn: (_id: string, r: { ok: true } | { ok: false; error: TurnError }) => {
      turns.push(r);
      Object.assign(rec, r.ok ? { lastTurnOk: true } : { lastTurnOk: false, lastError: r.error });
    },
    recordExit: (_id: string, p: { exit: ManagerRecord["exit"]; status?: ManagerRecord["status"]; note?: string; resumeAt?: string }) => {
      if (p.note) notes.push(p.note);
      Object.assign(rec, { exit: p.exit, status: p.status ?? rec.status, ...(p.note ? { note: p.note } : {}), ...(p.resumeAt ? { resumeAt: p.resumeAt } : {}) });
      return { ...rec };
    },
    sendNote: async (id: string) => {
      sends.push(id);
      if (o.sendFails) throw new Error("spawn failed");
      Object.assign(rec, { status: "working", pid: 43 });
    },
    resume: async () => undefined,
    dropResume: () => undefined,
  } as unknown as ManagerRegistry;
  const timers: Timer[] = [];
  const notified: NotifyKind[] = [];
  const reports: string[] = [];
  const logs: string[] = [];
  new CrashResumer({
    registry: reg, settings: MANAGERS_DEFAULTS, pushHealth: () => undefined, notify: (k) => void notified.push(k), log: (l) => void logs.push(l),
    paused: () => !!o.paused, unattended: () => !!o.unattended, report: (title) => (reports.push(title), true), now: () => T0,
    timers: { set: (fn, ms) => (timers.push({ fn, ms, live: true }), timers.at(-1)), clear: (h) => void ((h as Timer).live = false) },
  });
  const info = (over: Partial<ExitInfo> = {}): ExitInfo => ({ openCalls: [], ring: new Ring(), turnOpen: true, pendingApprovals: 0, sent: true, ...over });
  /** The child ends: its record as the registry writes it (`exitRecord`), then the exit hooks. */
  const end = (exit: Exit, stopReason: Parameters<typeof exitRecord>[1], cut?: Parameters<typeof exitRecord>[3], i = info()) => {
    const r = exitRecord(exit, stopReason, new Date(T0 + exits.length + timers.length), cut);
    Object.assign(rec, { exit: r.record, status: r.status, pid: null });
    for (const cb of exits) cb({ ...rec }, exit, i);
  };
  const sigint: Exit = { code: null, signal: "SIGINT", reason: "interrupted", stderrTail: "" };
  const stopped: Exit = { code: 0, signal: null, reason: "stopped", stderrTail: "" };
  const live = () => timers.filter((t) => t.live);
  /** Fires the oldest pending timer by hand (`ms` must match). */
  const fire = (ms: number) => {
    const t = live()[0]!;
    expect(t.ms).toBe(ms);
    t.live = false;
    t.fn();
  };
  /** A host interrupt's SIGINT fallback ends the child, and the chat does not carry on within the settle time. */
  const cut = (by: CutBy) => (end(sigint, null, by), fire(CUT_SETTLE_MS));
  /** The owner presses Stop (the registry runs its cancel hooks). */
  const ownerStop = () => cancels.forEach((cb) => cb(rec.id));
  return { rec, turns, sends, notes, notified, reports, logs, live, end, sigint, stopped, info, fire, cut, ownerStop };
}

describe("a manager suspended mid-work, not by its owner", () => {
  test("send-now, and the chat carries on with the sender's turn: nothing is stuck, no alert", () => {
    const s = setup({ unattended: true });
    s.end(s.sigint, null, { by: "send-now" });
    expect(s.notified).toEqual([]);
    Object.assign(s.rec, { status: "working", pid: 43 }); // the requeued turn started a new child
    s.fire(CUT_SETTLE_MS);
    expect([s.notified, s.notes, s.turns, s.reports]).toEqual([[], [], [], []]);
    expect(s.live()).toHaveLength(0);
    expect(s.logs.some((l) => l.includes("carried on after the interrupt"))).toBe(true);
  });

  test("an owner Stop during the settle wait cancels it: no alert, no note, no automatic resume", () => {
    const s = setup({ unattended: true });
    s.end(s.sigint, null, { by: "send-now" });
    expect(s.live().map((t) => t.ms)).toEqual([CUT_SETTLE_MS]);
    s.ownerStop();
    expect(s.live()).toHaveLength(0);
    expect([s.notified, s.notes, s.turns, s.reports, s.sends]).toEqual([[], [], [], [], []]);
  });

  test("send-now, and the chat stays suspended with its turn requeued: the alert", () => {
    const s = setup({ unattended: false });
    s.cut({ by: "send-now" });
    expect(s.rec).toMatchObject({ status: "suspended", exit: { reason: "cut", problem: "interrupted", cut: { by: "send-now" } } });
    expect(s.notified).toEqual(["suspended"]);
  });

  test("unattended: lastError, the host note, the alert and node report, then one automatic resume", async () => {
    const s = setup({ unattended: true });
    s.cut({ by: "send-now", rule: `a new message sent with "now"` });
    expect(s.rec).toMatchObject({ status: "suspended", lastTurnOk: false, lastError: { class: "interrupted" }, exit: { reason: "cut", problem: "interrupted" } });
    expect(s.notes[0]).toStartWith(`[claude-manager] No person rejected this. A new message sent with "now" stopped your turn`);
    expect(s.notes[0]).toEndWith("follow the owner's new message sent with this interrupt, not the task you were on.");
    expect(s.notified).toEqual(["suspended"]);
    expect(s.reports).toEqual([`Manager m1 suspended mid-work by a new message sent with "now"`]);
    expect(s.live().map((t) => t.ms)).toEqual([CUT_RESUME_DELAY_MS]);
    expect(s.rec.resumeAt).toBe(new Date(T0 + CUT_RESUME_DELAY_MS).toISOString());
    s.fire(CUT_RESUME_DELAY_MS);
    await Bun.sleep(0);
    expect(s.sends).toEqual(["m1"]);
  });

  test("no loop: cut again before any turn ended well, it alerts but is not resumed again", async () => {
    const s = setup({ unattended: true });
    s.cut({ by: "host" });
    s.fire(CUT_RESUME_DELAY_MS);
    await Bun.sleep(0);
    Object.assign(s.rec, { status: "working", pid: 43 });
    s.cut({ by: "host" });
    expect(s.notified).toEqual(["suspended", "suspended"]);
    expect(s.live()).toHaveLength(0);
    expect(s.sends).toEqual(["m1"]);
    expect(s.logs.some((l) => l.includes("not resumed again"))).toBe(true);
  });

  test("no loop when the resume itself fails: logged, never retried", async () => {
    const s = setup({ unattended: true, sendFails: true });
    s.cut({ by: "host" });
    s.fire(CUT_RESUME_DELAY_MS);
    await Bun.sleep(0);
    expect(s.logs.some((l) => l.includes("automatic resume failed: spawn failed"))).toBe(true);
    expect(s.live()).toHaveLength(0);
    expect(s.sends).toEqual(["m1"]);
  });

  test("after a good turn since the resume, a later cut is a new episode and resumes again", async () => {
    const s = setup({ unattended: true });
    s.cut({ by: "host" });
    s.fire(CUT_RESUME_DELAY_MS);
    await Bun.sleep(0);
    Object.assign(s.rec, { status: "working", pid: 43, lastTurnOk: true });
    s.cut({ by: "host" });
    expect(s.live().map((t) => t.ms)).toEqual([CUT_RESUME_DELAY_MS]);
  });

  test("attended: the alert, no automatic resume", () => {
    const s = setup({ unattended: false });
    s.cut({ by: "host" });
    expect(s.notified).toEqual(["suspended"]);
    expect(s.live()).toHaveLength(0);
  });

  test("a budget halt (interrupt, then the budget stop) gets the note and the alert, never a resume while paused", () => {
    const s = setup({ unattended: true, paused: true });
    s.end(s.stopped, "budget", { by: "budget", rule: "the budget guard (runaway)" }, s.info({ turnOpen: false }));
    expect(s.rec).toMatchObject({ status: "suspended", exit: { reason: "budget", problem: "interrupted" }, lastError: { class: "interrupted", message: "suspended mid-work by the budget guard (runaway); no person rejected it" } });
    expect(s.notes[0]).toContain("No person rejected this. The budget guard (runaway) stopped your turn");
    expect(s.notified).toEqual(["suspended"]);
    expect(s.reports).toHaveLength(1);
    expect(s.live()).toHaveLength(0);
  });

  test("a quiet budget pause (no turn, no interrupt) is no alert", () => {
    const s = setup({ unattended: true });
    s.end(s.stopped, "budget", undefined, s.info({ turnOpen: false }));
    expect(s.notified).toEqual([]);
    expect(s.turns).toEqual([]);
  });

  test("the owner's stop or interrupt: no alert, no note, no automatic resume", () => {
    const s = setup({ unattended: true });
    s.end(s.stopped, "owner");
    s.end(s.sigint, null, { by: "owner" });
    expect(s.rec.exit?.reason).toBe("owner");
    expect([s.notified, s.notes, s.turns, s.reports]).toEqual([[], [], [], []]);
    expect(s.live()).toHaveLength(0);
  });
});
