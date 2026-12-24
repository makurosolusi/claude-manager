import { describe, expect, test } from "bun:test";
import { reconcileProcesses, type ProcessProbe } from "../src/host/process.reconcile.ts";
import { ShellHistory } from "../src/host/shells.expect.ts";
import { findShellPid, matchKey, type ProcRow } from "../src/host/shells.liveness.ts";
import { shellHandlers } from "../src/host/shells.host.ts";
import { SHELL_ENDED_KEEP_MS, ShellTracker } from "../src/host/workers.shells.ts";
import { WorkerRegistry } from "../src/host/workers.registry.ts";
import { reconcileShells } from "../src/web/lib/workspace.background.ts";
import { endedText } from "../src/web/lib/shells.view.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const CLI = 4000; // test-only pids: nothing here signals or reads a real process
const SHELL = 4100;
const CMD = "echo Re-probe Google; sleep 30";
const MAX = 3_600_000;
const T0 = 1_000_000_000_000;
const proc = (pid: number, ppid: number, command: string): ProcRow => ({ pid, ppid, command });
const wrapper = (pid = SHELL, cmd = CMD): ProcRow => proc(pid, CLI, `/bin/zsh -c -l source snap.sh && eval '${cmd}' < /dev/null && pwd -P >| /tmp/cwd`);
const tracker = () => {
  const t = new ShellTracker(() => new ShellHistory(null));
  t.onTask({ type: "task", phase: "started", taskId: "sh1", description: CMD } as never, T0);
  return t;
};
const infoOf = (t: ShellTracker, now: number) => t.info(now, MAX, { managerId: "m", cwd: "/w" });

describe("shell liveness from the process table", () => {
  test("the key stops at the first quote; a too-short command has none", () => {
    expect(matchKey("cd /w && echo 'x'")).toBe("cd /w && echo");
    expect(matchKey("ls")).toBe("");
  });

  test("finds the descendant of the CLI that runs the command, not a stranger's or a claimed one", () => {
    const stranger = proc(5000, 1, `zsh -c eval '${CMD}'`);
    expect(findShellPid(CMD, CLI, [stranger, wrapper()], new Set())).toBe(SHELL);
    expect(findShellPid(CMD, CLI, [wrapper()], new Set([SHELL]))).toBeNull();
    expect(findShellPid(CMD, CLI, [stranger], new Set())).toBeNull();
  });
});

describe("a shell whose process exits without an end marker", () => {
  test("is found while it runs, then turns finished with its end time", () => {
    const t = tracker();
    expect(t.reconcile(T0 + 1000, () => [wrapper()], CLI)).toBe(0);
    expect(infoOf(t, T0 + 2000)[0]!.endedAt).toBeUndefined();
    expect(t.reconcile(T0 + 60_000, () => [], CLI)).toBe(1);
    const [row] = infoOf(t, T0 + 61_000);
    expect(row).toMatchObject({ taskId: "sh1", endedAt: T0 + 60_000, state: "ok" });
    expect(t.list(T0 + 61_000, MAX)).toEqual([]);
    expect(t.busy(T0 + 61_000, MAX)).toBe(false);
  });

  test("a reused pid with another command does not keep it alive", () => {
    const t = tracker();
    t.reconcile(T0 + 1000, () => [wrapper()], CLI);
    expect(t.reconcile(T0 + 2000, () => [proc(SHELL, 1, "/usr/bin/vim")], CLI)).toBe(1);
  });

  test("a later live event of the same task brings it back to running", () => {
    const t = tracker();
    t.reconcile(T0 + 1000, () => [wrapper()], CLI);
    t.reconcile(T0 + 2000, () => [], CLI);
    t.onTask({ type: "task", phase: "progress", taskId: "sh1" } as never, T0 + 3000);
    expect(t.list(T0 + 3000, MAX)).toHaveLength(1);
  });

  test("the process table is not read when no shell is open", () => {
    let reads = 0;
    new ShellTracker(() => new ShellHistory(null)).reconcile(T0, () => (reads++, []), CLI);
    expect(reads).toBe(0);
  });

  test("a stale finished row is cleaned after the keep time", () => {
    const t = tracker();
    t.reconcile(T0 + 1000, () => [wrapper()], CLI);
    t.reconcile(T0 + 2000, () => [], CLI);
    t.reconcile(T0 + 2000 + SHELL_ENDED_KEEP_MS - 1, () => [], CLI);
    expect(infoOf(t, T0 + 3000)).toHaveLength(1);
    t.reconcile(T0 + 2000 + SHELL_ENDED_KEEP_MS, () => [], CLI);
    expect(infoOf(t, T0 + 3000)).toEqual([]);
    expect(t.has("sh1")).toBe(false);
  });
});

describe("Dismiss", () => {
  test("removes that one row and no other", async () => {
    const t = tracker();
    t.onTask({ type: "task", phase: "started", taskId: "sh2", description: "bun test --all" } as never, T0);
    t.endAll(T0 + 5);
    const logs: string[] = [];
    const h = shellHandlers({ reg: { list: () => [{ id: "m" }], shellInfos: () => [], shellsOf: () => t, workerControl: () => ({ stopTask: async () => undefined }) }, db: null, log: (l) => logs.push(l) });
    expect(await h["shells.dismiss"]!({ managerId: "m", taskId: "sh1" }, {} as never)).toEqual({ taskId: "sh1", dismissed: true });
    expect(infoOf(t, T0 + 10).map((i) => i.taskId)).toEqual(["sh2"]);
    expect(() => h["shells.dismiss"]!({ managerId: "m", taskId: "sh1" }, {} as never)).toThrow();
  });
});

describe("the chat's status line", () => {
  const run = { taskId: "sh1", label: "running x", since: T0 };
  test("a shell the host found finished is not running, so nothing waits on it; it shows as ended", () => {
    const t = tracker();
    t.reconcile(T0 + 1000, () => [wrapper()], CLI);
    t.reconcile(T0 + 2000, () => [], CLI);
    const { running, ended } = reconcileShells([run], infoOf(t, T0 + 3000), T0 + 3000);
    expect(running).toEqual([]); // workspace.active.tsx: shells.length === 0 means idleShell is false, no "Waiting on a background command"
    expect(ended.map((i) => i.endedAt)).toEqual([T0 + 2000]);
    expect(endedText(T0 + 2000, "en-US")).toMatch(/^ended \d{1,2}:\d{2}/);
  });

  test("a shell the host lists as running keeps running; one it does not list drops after the grace", () => {
    const t = tracker();
    expect(reconcileShells([run], infoOf(t, T0 + 3000), T0 + 3000).running).toEqual([run]);
    expect(reconcileShells([run], [], T0 + 3000).running).toEqual([run]); // the host has not listed it yet
    expect(reconcileShells([run], [], T0 + 3_600_000).running).toEqual([]);
  });
});

describe("a helper's command, which the chat has no event for", () => {
  const by = { id: "toolu_h", name: "Cody", now: T0 + 10 };
  const helper = () => {
    const t = new ShellTracker(() => new ShellHistory(null));
    t.noteCall({ id: "toolu_1", name: "Bash", input: { command: "bun run dev", run_in_background: true } }, by);
    return t;
  };

  test("runs under the host's name for it, once, after the manager's earlier one; the id change does not double it", () => {
    const t = helper();
    const run = { taskId: "sh1", label: "running x", since: T0 };
    const before = reconcileShells([run], infoOf(t, T0 + 20), T0 + 20).running;
    expect(before).toEqual([run, { taskId: "toolu_1", label: "running bun run dev", since: T0 + 10 }]);
    t.noteResult({ toolUseId: "toolu_1", preview: "Command running in background with ID: bx1. Output is being written to: /tmp/claude-1/p/s/tasks/bx1.output" });
    const infos = infoOf(t, T0 + 30);
    expect(infos).toMatchObject([{ taskId: "bx1", toolUseId: "toolu_1", helper: "Cody" }]);
    expect(reconcileShells([], infos, T0 + 30).running.map((s) => s.taskId)).toEqual(["bx1"]);
    const known = { taskId: "bx1", label: "running bun run dev", since: T0 + 10 };
    expect(reconcileShells([known], infos, T0 + 30).running).toEqual([known]);
  });

  test("an ended one leaves running; the manager's unannounced one is never added", () => {
    const t = helper();
    t.endHelpers(T0 + 50, () => null);
    const { running, ended } = reconcileShells([], infoOf(t, T0 + 60), T0 + 60);
    expect(running).toEqual([]);
    expect(ended.map((i) => i.helper)).toEqual(["Cody"]);
    expect(reconcileShells([], infoOf(tracker(), T0 + 60), T0 + 60).running).toEqual([]);
  });
});

describe("a stalled worker whose process is gone", () => {
  const registry = () => {
    const w = new WorkerRegistry({ managerId: "m", now: () => T0, writeUnsafe: () => undefined });
    w.onEvent({ type: "message", msgId: "m1", text: "", toolUses: [{ id: "toolu_1", name: "Agent", input: { run_in_background: true, description: "build", prompt: "p" } }] });
    return w;
  };
  const probe = (alive: boolean): ProcessProbe => ({ scan: () => [], alive: () => alive });

  test("shows finished (stopped by the host, with an end time) and its shells end too", () => {
    const w = registry();
    w.shells.onTask({ type: "task", phase: "started", taskId: "sh1", description: CMD } as never, T0);
    expect(w.list().map((x) => x.status)).toEqual(["running"]);
    const logs: string[] = [];
    expect(reconcileProcesses([{ id: "m", workers: w, cliPid: CLI }], T0 + 5000, probe(false), (l) => logs.push(l))).toEqual(["m"]);
    expect(w.list()[0]).toMatchObject({ status: "stopped", by: "host" });
    expect(w.list()[0]!.endedAt).toBeDefined();
    expect(w.shells.list(T0 + 6000, MAX)).toEqual([]);
    expect(logs[0]).toContain("marked finished");
  });

  test("a live process leaves its workers alone; no child at all counts as gone", () => {
    const w = registry();
    expect(reconcileProcesses([{ id: "m", workers: w, cliPid: CLI }], T0, probe(true), () => undefined)).toEqual([]);
    expect(w.list()[0]!.status).toBe("running");
    expect(reconcileProcesses([{ id: "m", workers: w, cliPid: null }], T0, probe(true), () => undefined)).toEqual(["m"]);
  });

  test("a failed process listing is logged, not thrown", () => {
    const w = registry();
    w.shells.onTask({ type: "task", phase: "started", taskId: "sh1", description: CMD } as never, T0);
    const logs: string[] = [];
    const bad: ProcessProbe = { scan: () => { throw new Error("ps exited 1"); }, alive: () => true };
    expect(reconcileProcesses([{ id: "m", workers: w, cliPid: CLI }], T0, bad, (l) => logs.push(l))).toEqual([]);
    expect(logs[0]).toContain("ps exited 1");
  });
});
