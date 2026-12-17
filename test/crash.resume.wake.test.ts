import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { Approvals } from "../src/host/approvals.ts";
import { ChatProcess } from "../src/host/chat.process.ts";
import { HOST_RESTART_NOTE } from "../src/host/crash.recovery.ts";
import { CrashResumer } from "../src/host/crash.resume.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import { APP_MARK } from "../src/policy/policy.orders.delivered.ts";
import { useTempHome } from "./test.home.ts";

// CrashResumer.wake, autopilot's resume path, over a real registry and fake claude.

const FAKE = join(import.meta.dir, "fixtures", "fake-claude.ts");
const regs: ManagerRegistry[] = [];
afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});
const home = useTempHome();

async function setup(o: { paused?: boolean } = {}) {
  const sent: string[] = [];
  const logs: string[] = [];
  const reg = new ManagerRegistry({
    claudeBin: ["bun", FAKE], approvals: new Approvals({ timeoutMin: 0, audit: () => null }), env: { PATH: process.env.PATH ?? "", FAKE_CLAUDE_FIXTURE: "multi-turn" },
    onEvent: () => undefined, settings: MANAGERS_DEFAULTS, loadSnapshot: () => null, save: () => undefined, log: () => undefined, findTranscript: () => null,
    timeouts: { sigintAfterMs: 2000, sigtermAfterMs: 1000, sigkillAfterMs: 1000, interruptAckMs: 500 },
    spawn: (cmd, opts) => {
      const child = ChatProcess.spawn(cmd, opts);
      const send = child.send.bind(child);
      child.send = (text, uuid) => (sent.push(text), send(text, uuid));
      return child;
    },
  });
  regs.push(reg);
  const resumer = new CrashResumer({
    registry: reg, settings: MANAGERS_DEFAULTS, pushHealth: () => undefined, notify: () => undefined, log: (l) => logs.push(l), paused: () => !!o.paused,
    timers: { set: () => undefined, clear: () => undefined },
  });
  const dir = join(home.home, "proj");
  mkdirSync(dir, { recursive: true });
  const m = await reg.start({ cwd: realpathSync(dir) });
  await reg.stop(m.id);
  // What markHostRestarts leaves after a host restart.
  reg.recordExit(m.id, { exit: { code: null, signal: null, at: new Date().toISOString(), reason: "host-restart" }, status: "suspended", note: HOST_RESTART_NOTE });
  const rec = () => reg.list().find((x) => x.id === m.id)!;
  return { reg, resumer, sent, logs, id: m.id, rec };
}

describe("CrashResumer.wake", () => {
  test("resumes with the host-restart note as an app turn and counts it toward the loop limit", async () => {
    const s = await setup();
    expect(await s.resumer.wake(s.id, "resumed after a host restart", true)).toBe(true);
    expect(s.rec().pid).not.toBeNull();
    expect(s.sent.at(-1)).toBe(HOST_RESTART_NOTE);
    expect(s.sent.at(-1)!.startsWith(APP_MARK)).toBe(true); // the app's mark: never read as an owner order
    expect(s.rec().restarts).toHaveLength(1);
    expect(s.rec().hostResumes).toEqual(s.rec().restarts); // a resume after a host restart: counted, but not labelled a crash in the chat
    expect(s.logs).toContain(`manager ${s.id}: autopilot resumed after a host restart`);
  });

  test("the crash-loop limit is respected", async () => {
    const s = await setup();
    const now = Date.now();
    const restarts = [1, 2, 3].map((n) => new Date(now - n * 1000).toISOString());
    s.reg.recordExit(s.id, { exit: s.rec().exit, restarts });
    expect(await s.resumer.wake(s.id, "x", true)).toBe(false);
    expect(s.rec().pid).toBeNull();
    expect(s.logs.at(-1)).toContain("crash-loop limit is reached");
  });

  test("budget-paused and terminal-mode managers are skipped", async () => {
    const paused = await setup({ paused: true });
    expect(await paused.resumer.wake(paused.id, "x", true)).toBe(false);
    expect(paused.rec().pid).toBeNull();
    const term = await setup();
    await term.reg.setMode(term.id, "terminal", "test");
    expect(await term.resumer.wake(term.id, "x", true)).toBe(false);
    expect(term.rec().pid).toBeNull();
    expect(term.rec().restarts).toEqual([]);
  });
});
