import { describe, expect, test } from "bun:test";
import { readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_IDLE_MS, KILL_GRACE_MS, orphansTick, type OrphansDeps } from "../src/commands/dashboard.orphans.tick.ts";
import { dashboardsDir, listDashboards, registerDashboard, unregisterDashboard, type DashboardEntry } from "../src/server/dashboard.registry.ts";
import { useTempHome } from "./test.home.ts";
import { WATCHDOG_MAX_RUN_MS, watchdogVerdict } from "./test.preload.ts";

const NOW = Date.parse("2026-11-28T12:00:00Z"); // test-only
const OWNER_PORT = 5757; // test-only
const DASH_CMD = "bun /repo/src/cli.ts dashboard --port 5799"; // test-only

const entry = (over: Partial<DashboardEntry> = {}): DashboardEntry => ({
  pid: 4242,
  port: 5799,
  startedAt: new Date(NOW - 60 * 60_000).toISOString(),
  version: "0.0.0",
  agentSession: "11111111-2222-3333-4444-555555555555",
  ...over,
});

/** Fake world: `alive` pids answer signal 0 until SIGTERM/SIGKILL; every signal is recorded. */
function world(entries: DashboardEntry[], over: Partial<OrphansDeps> & { alive?: Set<number> } = {}) {
  const alive = over.alive ?? new Set(entries.map((e) => e.pid));
  const signals: [number, string | number][] = [];
  const removed: number[] = [];
  const deps: Partial<OrphansDeps> = {
    ps: () => DASH_CMD,
    kill: (pid, sig) => {
      signals.push([pid, sig]);
      if (!alive.has(pid)) throw Object.assign(new Error("no such process"), { code: "ESRCH" });
      if (sig !== 0) alive.delete(pid);
    },
    now: () => NOW,
    transcriptMtime: () => NOW - AGENT_IDLE_MS - 1,
    ownerPorts: async () => [OWNER_PORT],
    sleep: async () => {},
    list: () => entries,
    remove: (pid) => removed.push(pid),
    ...over,
  };
  const killed = () => signals.filter(([, s]) => s !== 0).map(([pid, s]) => `${pid}:${s}`);
  return { deps, signals, removed, killed };
}

describe("orphansTick", () => {
  test("kills an idle agent dashboard with SIGTERM and drops its entry", async () => {
    const w = world([entry()]);
    const warnings = await orphansTick(false, w.deps);
    expect(w.killed()).toEqual(["4242:SIGTERM"]);
    expect(w.removed).toEqual([4242]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("pid 4242");
  });

  test("escalates to SIGKILL after the grace period when SIGTERM is ignored", async () => {
    const slept: number[] = [];
    const alive = new Set([4242]);
    const w = world([entry()], { alive });
    const kill = w.deps.kill!;
    w.deps.kill = (pid, sig) => (sig === "SIGTERM" ? void w.signals.push([pid, sig]) : kill(pid, sig));
    w.deps.sleep = async (ms) => void slept.push(ms);
    await orphansTick(false, w.deps);
    expect(slept).toEqual([KILL_GRACE_MS]);
    expect(w.killed()).toEqual(["4242:SIGTERM", "4242:SIGKILL"]);
  });

  test("never touches the owner's port", async () => {
    const w = world([entry({ port: OWNER_PORT })]);
    expect(await orphansTick(false, w.deps)).toEqual([]);
    expect(w.killed()).toEqual([]);
  });

  test("never touches an entry without an agent session", async () => {
    const w = world([entry({ agentSession: null, startedAt: new Date(NOW - 48 * 3_600_000).toISOString() })]);
    await orphansTick(false, w.deps);
    expect(w.killed()).toEqual([]);
    expect(w.removed).toEqual([]);
  });

  test("leaves a recycled pid alone when ps shows another command", async () => {
    const w = world([entry()], { ps: () => "/usr/bin/vim notes.txt" });
    await orphansTick(false, w.deps);
    expect(w.killed()).toEqual([]);
  });

  test("leaves an agent dashboard whose session is still active", async () => {
    const w = world([entry()], { transcriptMtime: () => NOW - 60_000 });
    await orphansTick(false, w.deps);
    expect(w.killed()).toEqual([]);
  });

  test("an old dashboard is not killed by age: an active session or a missing transcript keeps it", async () => {
    const old = new Date(NOW - 48 * 3_600_000).toISOString(); // test-only
    const active = world([entry({ startedAt: old })], { transcriptMtime: () => NOW - 60_000 });
    await orphansTick(false, active.deps);
    expect(active.killed()).toEqual([]);
    const unknown = world([entry({ startedAt: old })], { transcriptMtime: () => null });
    await orphansTick(false, unknown.deps);
    expect(unknown.killed()).toEqual([]);
  });

  test("re-checks ps before SIGKILL so a pid reused during the grace period survives", async () => {
    const cmds = [DASH_CMD, "/usr/bin/vim notes.txt"]; // test-only: dashboard at the first check, reused pid after the grace sleep
    const w = world([entry()], { ps: () => cmds.shift() ?? null });
    const kill = w.deps.kill!;
    w.deps.kill = (pid, sig) => (sig === "SIGTERM" ? void w.signals.push([pid, sig]) : kill(pid, sig)); // SIGTERM ignored, pid stays alive
    await orphansTick(false, w.deps);
    expect(w.killed()).toEqual(["4242:SIGTERM"]);
  });

  test("skips its own pid", async () => {
    const w = world([entry({ pid: process.pid })]);
    await orphansTick(false, w.deps);
    expect(w.signals).toEqual([]);
  });

  test("cleans stale entries whose pid is dead", async () => {
    const w = world([entry({ pid: 9001 })], { alive: new Set() });
    expect(await orphansTick(false, w.deps)).toEqual([]);
    expect(w.removed).toEqual([9001]);
    expect(w.killed()).toEqual([]);
  });

  test("read-only skips the tick entirely", async () => {
    let listed = false;
    const w = world([entry()], { list: () => ((listed = true), [entry()]) });
    expect(await orphansTick(true, w.deps)).toEqual([]);
    expect(listed).toBe(false);
    expect(w.signals).toEqual([]);
  });

  test("a failing probe becomes a warning, not a throw", async () => {
    const w = world([entry()], { ownerPorts: async () => Promise.reject(new Error("bad config")) });
    expect(await orphansTick(false, w.deps)).toEqual(["left-over dashboards: bad config"]);
  });
});

describe("dashboard registry", () => {
  useTempHome();

  test("register writes a 0600 entry in a 0700 dir; unregister removes it", () => {
    const prev = process.env.CLAUDE_CODE_SESSION_ID;
    process.env.CLAUDE_CODE_SESSION_ID = "abc"; // test-only
    try {
      const e = registerDashboard(5799, new Date(NOW));
      expect(e).toMatchObject({ pid: process.pid, port: 5799, startedAt: new Date(NOW).toISOString(), agentSession: "abc" });
      expect(statSync(dashboardsDir()).mode & 0o777).toBe(0o700);
      expect(statSync(join(dashboardsDir(), `${process.pid}.json`)).mode & 0o777).toBe(0o600);
      expect(listDashboards()).toEqual([e]);
      unregisterDashboard();
      expect(listDashboards()).toEqual([]);
    } finally {
      if (prev === undefined) delete process.env.CLAUDE_CODE_SESSION_ID;
      else process.env.CLAUDE_CODE_SESSION_ID = prev;
    }
  });

  test("list drops malformed files and ignores foreign names", () => {
    registerDashboard(5799);
    writeFileSync(join(dashboardsDir(), "77.json"), "{nope");
    writeFileSync(join(dashboardsDir(), "notes.txt"), "keep");
    expect(listDashboards().map((e) => e.pid)).toEqual([process.pid]);
    expect(readdirSync(dashboardsDir()).sort()).toEqual([`${process.pid}.json`, "notes.txt"]);
  });

  test("list is empty when the dir does not exist", () => {
    expect(listDashboards()).toEqual([]);
  });
});

describe("test preload watchdog", () => {
  test("keeps running while the parent is the same and time remains", () => {
    expect(watchdogVerdict({ startPpid: 500, ppid: 500, elapsedMs: 1000 })).toBeNull();
  });

  test("exits when reparented (parent died)", () => {
    expect(watchdogVerdict({ startPpid: 500, ppid: 1, elapsedMs: 1000 })).toContain("parent 500 is gone");
  });

  test("exits after the max run time", () => {
    expect(watchdogVerdict({ startPpid: 500, ppid: 500, elapsedMs: WATCHDOG_MAX_RUN_MS })).toContain("min");
  });
});
