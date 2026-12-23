import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MANAGERS_DEFAULTS, type ManagersSettings } from "../src/config/config.managers.ts";
import { Approvals } from "../src/host/approvals.ts";
import { ChatProcess } from "../src/host/chat.process.ts";
import { CrashResumer } from "../src/host/crash.resume.ts";
import { SuspendWatch } from "../src/host/suspend.watch.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { ManagerRegistry, NOTE_MAX_CHARS } from "../src/host/manager.registry.ts";
import { useTempHome } from "./test.home.ts";

// The automatic crash resume (PLAN/10 §7.3) over a real registry and fake claude, with timers fired by hand.

const FAKE = join(import.meta.dir, "fixtures", "fake-claude.ts");
const regs: ManagerRegistry[] = [];
// Before useTempHome: afterEach hooks run in registration order, so children stop while this test's HOME exists.
afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});
const home = useTempHome();

interface Timer { fn: () => void; ms: number; live: boolean }

function setup(o: { fixture?: string; settings?: Partial<ManagersSettings>; paused?: () => boolean; unattended?: boolean } = {}) {
  const env: Record<string, string> = { PATH: process.env.PATH ?? "", FAKE_CLAUDE_FIXTURE: o.fixture ?? "crash" };
  const sent: string[] = [];
  const children: ChatProcess[] = [];
  const pushed: ManagerRecord[] = [];
  const timers: Timer[] = [];
  const notified: string[] = [];
  const settings = { ...MANAGERS_DEFAULTS, ...o.settings };
  const reg = new ManagerRegistry({
    claudeBin: ["bun", FAKE], approvals: new Approvals({ timeoutMin: 0, audit: () => null }), env, onEvent: () => undefined,
    settings, loadSnapshot: () => null, save: () => undefined, log: () => undefined, findTranscript: () => null,
    timeouts: { sigintAfterMs: 2000, sigtermAfterMs: 1000, sigkillAfterMs: 1000, interruptAckMs: 500 },
    spawn: (cmd, opts) => {
      const child = ChatProcess.spawn(cmd, opts);
      const send = child.send.bind(child);
      child.send = (text, uuid) => (sent.push(text), send(text, uuid));
      children.push(child);
      return child;
    },
  });
  regs.push(reg);
  const resumer = new CrashResumer({
    registry: reg, settings, pushHealth: (rec) => pushed.push(rec), notify: (k) => void notified.push(k), log: () => undefined, unattended: () => !!o.unattended,
    ...(o.paused ? { paused: o.paused } : {}),
    timers: { set: (fn, ms) => (timers.push({ fn, ms, live: true }), timers.at(-1)), clear: (h) => void ((h as Timer).live = false) },
  });
  const until = async <T>(get: () => T | undefined | false, what: string, ms = 5000): Promise<T> => {
    for (const deadline = Date.now() + ms; ; await Bun.sleep(10)) {
      const v = get();
      if (v !== undefined && v !== false) return v;
      if (Date.now() > deadline) throw new Error(`no ${what} within ${ms} ms`);
    }
  };
  const live = () => timers.filter((t) => t.live);
  const rec = (id: string) => reg.list().find((m) => m.id === id)!;
  /** Waits until the n-th child exit was handled (each handled exit pushes health). */
  const exits = (n: number) => until(() => pushed.length >= n, `exit ${n}`);
  /** Fires the one pending timer by hand. */
  const fire = () => {
    const [t] = live();
    expect(t).toBeDefined();
    t!.live = false;
    t!.fn();
  };
  return { reg, env, sent, children, pushed, timers, live, rec, until, exits, fire, resumer, notified };
}

function project(): string {
  const dir = join(home.home, "proj");
  mkdirSync(dir, { recursive: true });
  return realpathSync(dir);
}

/** A fixture that inits, opens one Bash call and dies with it open. */
function openBashFixture(command: string): string {
  const head = readFileSync(join(import.meta.dir, "fixtures", "stream-json", "crash.jsonl"), "utf8").split("\n").slice(0, 4);
  const call = { type: "assistant", parent_tool_use_id: null, message: { id: "msg_b", content: [{ type: "tool_use", id: "toolu_b", name: "Bash", input: { command } }] } };
  const path = join(home.home, "open-bash.jsonl");
  writeFileSync(path, [...head, JSON.stringify(call), JSON.stringify({ __cue: "exit", code: 1 })].join("\n"));
  return path;
}

/** A fixture whose child inits, reports an authentication failure and dies (Claude is not signed in). */
function signedOutFixture(): string {
  const head = readFileSync(join(import.meta.dir, "fixtures", "stream-json", "crash.jsonl"), "utf8").split("\n").slice(0, 4);
  const retry = { type: "system", subtype: "api_retry", attempt: 1, max_retries: 3, retry_delay_ms: 1, error: "authentication_failed" };
  const path = join(home.home, "signed-out.jsonl");
  writeFileSync(path, [...head, JSON.stringify(retry), JSON.stringify({ __cue: "exit", code: 1 })].join("\n"));
  return path;
}

describe("automatic crash resume", () => {
  test("a crash after an authentication failure is startup-failed with problem signed-out; an ordinary crash has no problem", async () => {
    const out = setup({ fixture: signedOutFixture() });
    const m = await out.reg.start({ cwd: project(), prompt: "hi" });
    await out.exits(1);
    expect(out.rec(m.id).exit).toMatchObject({ reason: "startup-failed", problem: "signed-out" });
    const plain = setup();
    const p = await plain.reg.start({ cwd: project(), prompt: "write a long essay" });
    await plain.exits(1);
    expect(plain.rec(p.id).exit?.problem).toBeUndefined();
  }, 20_000);

  test("10 s, then 60 s, then 5 min; the 4th crash in the window is a loop", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: project(), prompt: "write a long essay" });
    await s.exits(1);
    expect(s.live().map((t) => t.ms)).toEqual([10_000]);
    // (no asymmetric matcher on `restarts`: bun's toMatchObject writes it into the received array)
    expect(s.rec(m.id)).toMatchObject({ status: "exited", exit: { reason: "crash" } });
    expect(s.rec(m.id).restarts).toHaveLength(1);
    expect(Date.parse(s.rec(m.id).resumeAt!) - Date.now()).toBeWithin(9_000, 10_001);
    for (const [n, ms] of [[2, 60_000], [3, 300_000]] as const) {
      s.fire();
      await s.until(() => s.live().length === 1, `timer ${n}`); // set when the resumed child crashed again
      expect(s.live().map((t) => t.ms)).toEqual([ms]);
    }
    s.fire();
    await s.until(() => s.rec(m.id).exit?.reason === "crash-loop", "crash-loop");
    expect(s.live()).toEqual([]);
    expect(s.rec(m.id).resumeAt).toBeUndefined();
    expect(s.children).toHaveLength(4);
    // every automatic resume sent exactly its crash note as the turn
    expect(s.sent.slice(1).every((t) => t.startsWith("[claude-manager] You were restarted after a crash at "))).toBe(true);
    expect(s.sent).toHaveLength(4);
  }, 20_000);

  test("the note is sent once: as the resume's turn, not again ahead of the next message", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: project(), prompt: "write a long essay" });
    await s.exits(1);
    const note = s.rec(m.id).note!;
    s.env.FAKE_CLAUDE_FIXTURE = "multi-turn";
    s.fire();
    await s.until(() => s.sent.length === 2, "the note's turn");
    expect(s.sent[1]).toBe(note);
    expect(s.rec(m.id).note).toBeUndefined();
    await s.reg.send(m.id, "next", "u-2", "owner");
    expect(s.sent).toEqual(["write a long essay", note, "next"]);
  }, 20_000);

  test("an idle crash schedules nothing; the next message carries the note once", async () => {
    const s = setup({ fixture: "multi-turn" });
    const m = await s.reg.start({ cwd: project(), prompt: "hi" });
    await s.until(() => s.rec(m.id).status === "waiting", "turn end");
    process.kill(s.children[0]!.pid!, "SIGKILL");
    await s.exits(1);
    expect(s.rec(m.id)).toMatchObject({ status: "suspended", exit: { reason: "crash" } });
    expect(s.timers).toEqual([]);
    const note = s.rec(m.id).note!;
    await s.reg.send(m.id, "hello", "u-2");
    await s.reg.send(m.id, "again", "u-3", "owner");
    expect(s.sent.slice(1)).toEqual([`${note}\n\nhello`, "again"]);
  }, 20_000);

  test("an unpinned manager is not resumed", async () => {
    const s = setup({ fixture: "multi-turn" });
    const cwd = project();
    await s.reg.start({ cwd });
    s.env.FAKE_CLAUDE_FIXTURE = "crash";
    const b = await s.reg.start({ cwd, separate: true, prompt: "write a long essay" });
    await s.exits(1);
    expect(s.rec(b.id)).toMatchObject({ pinned: false, exit: { reason: "crash" } });
    expect(s.timers).toEqual([]);
  }, 20_000);

  test("a budget stop mid-turn keeps its reason, gets the no-person note and lastError, and is never resumed on an attended machine", async () => {
    const s = setup({ fixture: openTurnFixture() });
    const m = await s.reg.start({ cwd: project(), prompt: "write a long essay" });
    expect(m.pinned).toBe(true);
    await s.until(() => s.rec(m.id).status === "working", "an open turn");
    await s.reg.stop(m.id, "budget");
    await s.exits(1);
    expect(s.rec(m.id)).toMatchObject({ status: "suspended", exit: { reason: "budget", problem: "interrupted" }, lastTurnOk: false, lastError: { class: "interrupted" } });
    expect(s.timers).toEqual([]);
    expect(s.rec(m.id).note).toContain("No person rejected this. The budget guard stopped your turn");
  }, 20_000);

  test("send-now through the SIGINT fallback carries on: the turn starts a new child, no wait left, no alert", async () => {
    const s = setup({ fixture: openTurnFixture(), unattended: true });
    const m = await s.reg.start({ cwd: project(), prompt: "write a long essay" });
    await s.until(() => s.children[0]?.ring.snapshot().some((e) => e.type === "meta"), "init");
    await s.reg.interrupt(m.id, { by: "send-now" }); // no ack from the fake: SIGINT, and it waits for the exit
    expect(s.rec(m.id)).toMatchObject({ pid: null, exit: { reason: "cut", cut: { by: "send-now" } } });
    await s.reg.send(m.id, "do this instead", crypto.randomUUID(), "owner");
    expect(s.children).toHaveLength(2);
    expect(s.sent.at(-1)).toContain("do this instead");
    expect(s.live()).toEqual([]); // the send cancelled the settle check
    expect(s.notified).toEqual([]);
    expect(s.rec(m.id).note).toBeUndefined();
  }, 20_000);

  test("an owner Stop right after a host cut cancels the settle check: no alert, no automatic resume", async () => {
    const s = setup({ fixture: openTurnFixture(), unattended: true });
    const m = await s.reg.start({ cwd: project(), prompt: "write a long essay" });
    await s.until(() => s.children[0]?.ring.snapshot().some((e) => e.type === "meta"), "init");
    await s.reg.interrupt(m.id, { by: "send-now" });
    expect(s.live()).toHaveLength(1);
    await s.reg.stop(m.id);
    expect(s.live()).toEqual([]);
    expect(s.notified).toEqual([]);
    // The owner's Stop re-files the suspended manager's exit as the owner's: the watchdog never alerts on it, open tasks or not.
    expect(s.rec(m.id)).toMatchObject({ status: "suspended", exit: { reason: "owner", cut: { by: "send-now" } } });
    const alerts: string[] = [];
    const watch = new SuspendWatch({ list: () => s.reg.list(), openTasks: () => 3, alert: (r) => void alerts.push(r.id), now: () => Date.now() + 60 * 60_000 });
    expect([watch.tick(), alerts]).toEqual([[], []]);
  }, 20_000);

  test("budget paused: a crash schedules no resume, and a pause during the backoff skips the send", async () => {
    let paused = true;
    const s = setup({ paused: () => paused });
    const m = await s.reg.start({ cwd: project(), prompt: "write a long essay" });
    await s.exits(1);
    expect(s.rec(m.id)).toMatchObject({ exit: { reason: "crash" } });
    expect(s.timers).toEqual([]);
    expect(s.rec(m.id).resumeAt).toBeUndefined();

    paused = false;
    await s.reg.forget(m.id);
    const b = await s.reg.start({ cwd: project(), prompt: "write a long essay" });
    await s.exits(2);
    expect(s.live()).toHaveLength(1);
    paused = true; // the budget paused while the backoff ran
    s.fire();
    await Bun.sleep(50);
    expect(s.children).toHaveLength(2); // no respawn for the resume
    expect(s.sent).toEqual(["write a long essay", "write a long essay"]);
    expect(s.rec(b.id).pid).toBeNull();
  }, 20_000);

  test("a pause during the backoff clears resumeAt and pushes the record, so health no longer says resuming", async () => {
    let paused = false;
    const s = setup({ paused: () => paused });
    const m = await s.reg.start({ cwd: project(), prompt: "write a long essay" });
    await s.exits(1);
    expect(s.rec(m.id).resumeAt).toBeDefined();
    paused = true;
    const before = s.pushed.length;
    s.fire();
    expect(s.rec(m.id).resumeAt).toBeUndefined();
    expect(s.pushed.length).toBe(before + 1);
    expect(s.pushed.at(-1)!.resumeAt).toBeUndefined();
  }, 20_000);

  test("an open git push or an owner-only call is unsafe and not resumed", async () => {
    for (const command of ["git push origin main", "npm publish"]) {
      const s = setup({ fixture: openBashFixture(command) });
      const m = await s.reg.start({ cwd: project(), prompt: "ship it" });
      await s.exits(1);
      expect(s.rec(m.id).exit?.reason).toBe("crash-unsafe");
      expect(s.timers).toEqual([]);
      await s.reg.forget(m.id);
    }
  }, 20_000);

  test("crashMaxResumes 0 never resumes", async () => {
    const s = setup({ settings: { crashMaxResumes: 0 } });
    const m = await s.reg.start({ cwd: project(), prompt: "write a long essay" });
    await s.exits(1);
    expect(s.rec(m.id).exit?.reason).toBe("crash");
    expect(s.timers).toEqual([]);
  }, 20_000);
});

/** A fixture that inits and starts the turn, then keeps it open until the child is killed. */
function openTurnFixture(): string {
  const head = readFileSync(join(import.meta.dir, "fixtures", "stream-json", "crash.jsonl"), "utf8").split("\n").slice(0, 4);
  const path = join(home.home, "open-turn.jsonl");
  writeFileSync(path, head.join("\n"));
  return path;
}

describe("pending notes", () => {
  test("a crash note is appended to a queued owner note; the resume's turn carries both", async () => {
    const s = setup({ fixture: openTurnFixture() });
    const m = await s.reg.start({ cwd: project(), prompt: "delegate" });
    await s.until(() => s.children[0]?.ring.snapshot().some((e) => e.type === "meta"), "init"); // a kill before init is startup-failed
    const owner = "[claude-manager] The owner stopped worker coder (a1). Don't restart it.";
    await s.reg.workerControl(m.id)!.note(owner);
    expect(s.rec(m.id).note).toBe(owner); // queued: the turn is still running
    process.kill(s.children[0]!.pid, "SIGKILL");
    await s.exits(1);
    const note = s.rec(m.id).note!;
    // This child never echoed the prompt nor answered it, so what happened stands first and the unread prompt last.
    expect(note).toStartWith("[claude-manager] You were restarted after a crash at ");
    expect(note).toEndWith(`\n\n${owner}\n\n[claude-manager] These messages reached your previous session but it ended before reading them:\n\ndelegate`);
    s.env.FAKE_CLAUDE_FIXTURE = "multi-turn";
    s.fire();
    await s.until(() => s.sent.length === 2, "the note's turn");
    expect(s.sent[1]).toBe(note);
  }, 20_000);

  test("notes are capped at NOTE_MAX_CHARS, keeping the newest", async () => {
    const s = setup({ fixture: "multi-turn" });
    const m = await s.reg.start({ cwd: project() });
    const exit = s.rec(m.id).exit;
    s.reg.recordExit(m.id, { exit, note: "x".repeat(NOTE_MAX_CHARS) });
    const rec = s.reg.recordExit(m.id, { exit, note: "newest" });
    expect(rec.note!.length).toBe(NOTE_MAX_CHARS);
    expect(rec.note).toEndWith("x\n\nnewest");
  }, 20_000);
});

describe("after dispose", () => {
  test("a late fire sends nothing and a later exit is neither classified nor pushed", async () => {
    const s = setup();
    const cwd = project();
    const m = await s.reg.start({ cwd, prompt: "write a long essay" });
    await s.exits(1);
    const [t] = s.live();
    s.resumer.dispose();
    expect(s.live()).toEqual([]);
    t!.fn(); // a timer callback that slipped past clear
    await Bun.sleep(50);
    expect(s.sent).toHaveLength(1);
    expect(s.children).toHaveLength(1);
    const b = await s.reg.start({ cwd, separate: true, prompt: "write a long essay" });
    await s.until(() => s.rec(b.id).exit, "second exit");
    await Bun.sleep(50);
    expect(s.pushed).toHaveLength(1);
    expect(s.rec(b.id).restarts).toEqual([]);
    expect(s.rec(m.id).restarts).toHaveLength(1);
  }, 20_000);
});

describe("cancelling a pending resume", () => {
  const crashed = async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: project(), prompt: "write a long essay" });
    await s.exits(1);
    expect(s.live()).toHaveLength(1);
    s.env.FAKE_CLAUDE_FIXTURE = "multi-turn";
    return { s, id: m.id };
  };

  test("a send before the timer fires cancels it", async () => {
    const { s, id } = await crashed();
    await s.reg.send(id, "go on", "u-2");
    expect(s.live()).toEqual([]);
    expect(s.rec(id).resumeAt).toBeUndefined();
    expect(s.sent.at(-1)).toEndWith("\n\ngo on"); // the note rides along once
  }, 20_000);

  test("stop cancels it", async () => {
    const { s, id } = await crashed();
    await s.reg.stop(id);
    expect(s.live()).toEqual([]);
    expect(s.rec(id).resumeAt).toBeUndefined();
  }, 20_000);

  test("unpin and forget cancel it", async () => {
    const a = await crashed();
    a.s.reg.pin(a.id, false);
    expect(a.s.live()).toEqual([]);
    const b = await crashed();
    await b.s.reg.forget(b.id);
    expect(b.s.live()).toEqual([]);
  }, 20_000);

  test("a timer that fires after the manager came back does nothing", async () => {
    const { s, id } = await crashed();
    const [t] = s.live();
    await s.reg.resume(id); // cancels; a late fire must not send anything
    t!.fn();
    await Bun.sleep(50);
    expect(s.sent).toHaveLength(1);
  }, 20_000);
});
