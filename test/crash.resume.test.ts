import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MANAGERS_DEFAULTS, type ManagersSettings } from "../src/config/config.managers.ts";
import { Approvals } from "../src/host/approvals.ts";
import { ChatProcess } from "../src/host/chat.process.ts";
import { CrashResumer } from "../src/host/crash.resume.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import { useTempHome } from "./test.home.ts";

// The automatic crash resume (PLAN/10 §7.3) over a real registry and fake claude, with timers fired by hand.

const FAKE = join(import.meta.dir, "fixtures", "fake-claude.ts");
const home = useTempHome();
const regs: ManagerRegistry[] = [];
afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});

interface Timer { fn: () => void; ms: number; live: boolean }

function setup(o: { fixture?: string; settings?: Partial<ManagersSettings> } = {}) {
  const env: Record<string, string> = { PATH: process.env.PATH ?? "", FAKE_CLAUDE_FIXTURE: o.fixture ?? "crash" };
  const sent: string[] = [];
  const children: ChatProcess[] = [];
  const pushed: ManagerRecord[] = [];
  const timers: Timer[] = [];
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
    registry: reg, settings, pushHealth: (rec) => pushed.push(rec), notify: () => undefined, log: () => undefined,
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
  return { reg, env, sent, children, pushed, timers, live, rec, until, exits, fire, resumer };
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

describe("automatic crash resume", () => {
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
    await s.reg.send(m.id, "next", "u-2");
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
    await s.reg.send(m.id, "again", "u-3");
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
