import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { Approvals } from "../src/host/approvals.ts";
import type { UiEvent } from "../src/host/chat.events.ts";
import { workerBusyMaxMs } from "../src/host/manager.lifecycle.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import type { HandlerContext } from "../src/host/host.socket.ts";
import { canResume, workersHandlers } from "../src/host/workers.control.ts";
import { workersUnsafePath, type WorkerRegistry } from "../src/host/workers.registry.ts";
import { useTempHome } from "./test.home.ts";

// The idle reaper and background workers: a confirmed worker keeps its manager awake for a bounded time.

const FAKE = join(import.meta.dir, "fixtures", "fake-claude.ts");
const T0 = Date.parse("2026-11-28T10:00:00Z"); // test-only
const MIN = 60_000;
const regs: ManagerRegistry[] = [];
afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});
const home = useTempHome();

/** A turn that launches background worker a1 (confirmed by task_started) whose Bash call never answers, then ends. */
function fixture(command: string): string {
  const path = join(home.home, `fixture-${crypto.randomUUID()}.jsonl`);
  writeFileSync(path, [
    { __cue: "wait_user" },
    { type: "command_lifecycle", command_uuid: "{{USER_UUID}}", state: "started" },
    { type: "assistant", parent_tool_use_id: null, message: { id: "msg_a", content: [{ type: "tool_use", id: "toolu_1", name: "Agent", input: { subagent_type: "coder", prompt: "p", run_in_background: true } }] } },
    { type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "async_launched agentId: a1" }] } },
    { type: "system", subtype: "task_started", task_id: "task-9", tool_use_id: "toolu_1", agent_id: "a1" },
    { type: "assistant", parent_tool_use_id: "toolu_1", agent_id: "a1", message: { content: [{ type: "tool_use", id: "bash_1", name: "Bash", input: { command } }] } },
    { type: "result", subtype: "success", is_error: false, user_message_uuid: "{{USER_UUID}}" },
  ].map((l) => JSON.stringify(l)).join("\n"));
  return path;
}

async function setup(command: string, settings = MANAGERS_DEFAULTS) {
  const clock = { t: T0 };
  let turnEnded = false;
  const turns: string[] = []; // the first turn written to each child
  const reg = new ManagerRegistry({
    claudeBin: ["bun", FAKE], approvals: new Approvals({ timeoutMin: 0, audit: () => null }),
    env: { PATH: process.env.PATH ?? "", FAKE_CLAUDE_FIXTURE: fixture(command) },
    onEvent: (e) => void (e.type === "ev" && (e.ev as UiEvent).type === "turn_end" && (turnEnded = true)), now: () => new Date(clock.t),
    settings, firstTurn: (_rec, text) => (turns.push(text), text), loadSnapshot: () => null, save: () => undefined, log: () => undefined, findTranscript: () => null,
  });
  regs.push(reg);
  const dir = join(home.home, "proj");
  mkdirSync(dir, { recursive: true });
  const m = await reg.start({ cwd: realpathSync(dir), prompt: "delegate" });
  for (const end = Date.now() + 5000; !turnEnded; await Bun.sleep(10)) if (Date.now() > end) throw new Error("no turn_end");
  return { reg, m, clock, turns, dir };
}

/** Sets up a manager whose worker task-9 the reaper stopped. */
async function reaped(settings = MANAGERS_DEFAULTS) {
  const s = await setup("sleep 3600", settings);
  s.clock.t = T0 + workerBusyMaxMs(MANAGERS_DEFAULTS);
  expect(await s.reg.reapTick()).toEqual([s.m.id]);
  const h = workersHandlers({ live: (id) => s.reg.workerControl(id), list: (id) => s.reg.workerList(id), audit: () => null, log: () => undefined });
  const resume = () => h["workers.control"]({ managerId: s.m.id, by: "loopback", taskId: "task-9", action: "resume" }, {} as HandlerContext);
  return { ...s, resume };
}

describe("reap with background workers", () => {
  test("WORKER_BUSY_MAX_MS is 3 idle windows", () => {
    expect(workerBusyMaxMs(MANAGERS_DEFAULTS)).toBe(3 * MANAGERS_DEFAULTS.hostIdleSuspendMin * MIN);
  });

  test("no reap while a confirmed worker is active; reaped after WORKER_BUSY_MAX_MS, the worker stopped by the host and resumable", async () => {
    const s = await setup("sleep 3600");
    expect(s.reg.workerList(s.m.id)).toMatchObject([{ taskId: "task-9", status: "running" }]);
    s.clock.t = T0 + (MANAGERS_DEFAULTS.hostIdleSuspendMin + 1) * MIN;
    expect(await s.reg.reapTick()).toEqual([]);
    s.clock.t = T0 + workerBusyMaxMs(MANAGERS_DEFAULTS);
    expect(await s.reg.reapTick()).toEqual([s.m.id]);
    const [w] = s.reg.workerList(s.m.id);
    expect(w).toMatchObject({ status: "stopped", by: "host" });
    expect(canResume(w!)).toBe(true);
  });

  test("Resume on a reaped manager resumes it, then sends the brief turn to the new child", async () => {
    const s = await reaped();
    expect(s.reg.status(s.m.id).manager.pid).toBeNull();
    expect((await s.resume()).results).toEqual([{ taskId: "task-9", outcome: "resumed" }]);
    expect(s.reg.status(s.m.id).manager.pid).not.toBeNull();
    expect(s.turns).toHaveLength(2);
    // The reap ended the CLI the worker ran in: SendMessage revival is only proven in one process, so a new Agent.
    expect(s.turns[1]).toStartWith("[claude-manager] Owner: resume worker coder (task-9). Start a new background Agent");
    expect(s.reg.workerList(s.m.id)).toMatchObject([{ taskId: "task-9", status: "running", by: "owner" }]);
  });

  test("a host-stopped worker stays listed and resumable after the manager restarts", async () => {
    const s = await reaped();
    await s.reg.resume(s.m.id); // a new child, no turn yet
    expect(s.reg.status(s.m.id).manager.pid).not.toBeNull();
    const [w] = s.reg.workerList(s.m.id);
    expect(w).toMatchObject({ taskId: "task-9", status: "stopped", by: "host" });
    expect(canResume(w!)).toBe(true);
    expect((await s.resume()).results).toEqual([{ taskId: "task-9", outcome: "resumed" }]);
  });

  test("Resume at the manager cap with every other manager busy is refused with 409 and sends nothing", async () => {
    const s = await reaped({ ...MANAGERS_DEFAULTS, hostMaxManagers: 1 });
    await s.reg.start({ cwd: s.dir, separate: true, prompt: "work" });
    await expect(s.resume()).rejects.toMatchObject({ reason: "conflict", message: expect.stringContaining("manager cap reached") });
    expect(s.reg.status(s.m.id).manager.pid).toBeNull();
    expect(s.reg.workerList(s.m.id)).toMatchObject([{ taskId: "task-9", status: "stopped", by: "host" }]);
  });

  test("a suspended terminal-mode manager is no 501: its carried workers list and stay resumable", async () => {
    const s = await reaped();
    await s.reg.setMode(s.m.id, "terminal", "loopback"); // suspended: only flips
    expect(s.reg.status(s.m.id).manager).toMatchObject({ mode: "terminal", pid: null });
    expect(s.reg.workerList(s.m.id)).toMatchObject([{ taskId: "task-9", status: "stopped", by: "host" }]);
    expect(canResume(s.reg.workerControl(s.m.id).workers.find("task-9")!)).toBe(true);
  });

  test("a throwing markAllStopped still removes the unsafe workers file", async () => {
    const s = await setup("git push origin main");
    const path = workersUnsafePath(s.m.id);
    expect(existsSync(path)).toBe(true);
    (s.reg.workerControl(s.m.id)!.workers as WorkerRegistry).markAllStopped = () => { throw new Error("mark failed"); };
    await s.reg.stop(s.m.id);
    expect(existsSync(path)).toBe(false);
  });
});
