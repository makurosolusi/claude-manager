import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { hostCommand, NO_OP_FLAGS_NOTE, restartDeps } from "../src/commands/host.command.ts";
import { deferredDashboardLine } from "../src/commands/install.command.ts";
import { openDb } from "../src/db/db.schema.ts";
import { busyChats, busyText, PTY_DRAIN_MAX_MS, type BusyChat } from "../src/host/host.busy.ts";
import { HostCallError } from "../src/host/host.client.ts";
import { writeBeat } from "../src/policy/heartbeat.ts";
import { heldOutside, resetAgentsCache } from "../src/server/managers.service.ts";
import { managerStatus } from "../src/web/lib/managers.status.ts";
import { pausedNote } from "../src/web/lib/workspace.model.ts";
import { reg, T0 } from "./workers.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

// `host restart` runs at once whatever is busy (its old flags are no-ops); a background shell keeps a chat busy; a
// session the owner resumed in a terminal reads "Running in a terminal", not "Paused".

useTempHome();
const BUSY: BusyChat[] = [{ id: "aaaaaaaa-0000-4000-8000-000000000001", name: "Fix login", workers: ["coder", "tester"] }]; // test-only
const REPORT = { ms: 2400, reattached: 5, resumed: 1, cut: 0, workLost: 0 }; // test-only

describe("host restart no longer waits on busy chats", () => {
  test("--force and --when-idle are accepted, say once they do nothing, and the restart runs at once", async () => {
    const calls: string[] = [];
    const saved = { ...restartDeps };
    Object.assign(restartDeps, { restartHost: async () => (calls.push("restart"), { pid: 4242, report: REPORT }), restartDashboard: async () => ({ serviceRestarted: false, openShells: 0 }) });
    const err = spyOn(console, "error").mockImplementation(() => {});
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(await hostCommand.run(["restart", "--force", "--when-idle"])).toBe(0);
      expect(err.mock.calls.map((c) => c[0])).toEqual([NO_OP_FLAGS_NOTE]);
      expect(log.mock.calls.map((c) => c[0])).toEqual(["Restarted in 2.4 s · 5 kept running · 1 resumed · work lost 0 (pid 4242)"]);
      err.mockClear();
      expect(await hostCommand.run(["restart"])).toBe(0);
      expect(err).not.toHaveBeenCalled();
    } finally {
      err.mockRestore();
      log.mockRestore();
      Object.assign(restartDeps, saved);
    }
    expect(calls).toEqual(["restart", "restart"]); // never asked which chats are busy
  });

  test("terminals open in the dashboard: the host restarts, the dashboard is left running and the owner is told", async () => {
    const saved = { ...restartDeps };
    const asked: string[] = [];
    Object.assign(restartDeps, { restartHost: async () => ({ pid: 7, report: REPORT }), restartDashboard: async (line: string) => (asked.push(line), { serviceRestarted: false, openShells: 2 }) });
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(await hostCommand.run(["restart"])).toBe(0);
      expect(log.mock.calls.map((c) => c[0])).toEqual([`Restarted in 2.4 s · 5 kept running · 1 resumed · work lost 0 (pid 7)\n${deferredDashboardLine(2)}`]);
    } finally {
      log.mockRestore();
      Object.assign(restartDeps, saved);
    }
    expect(asked).toEqual(["Restarted in 2.4 s · 5 kept running · 1 resumed · work lost 0"]); // the marker carries the host line
  });

  test("a terminal chat gets one bounded quiet-wait; the busy text still names chats", () => {
    expect(PTY_DRAIN_MAX_MS).toBe(60_000);
    expect(busyText([...BUSY, { id: "bbbbbbbb-1", name: null, workers: [] }])).toBe('2 chats are busy: "Fix login" (workers: coder, tester); bbbbbbbb');
  });
});

describe("an older host without the busy verb", () => {
  const ID = "dddddddd-0000-4000-8000-000000000001"; // test-only
  const fake = (list: unknown) => (async (req: { verb: string }) => {
    if (req.verb === "busy") throw new HostCallError('unknown verb "busy"', 400);
    if (req.verb === "list") return list;
    throw new Error(`unexpected verb ${req.verb}`);
  }) as never;
  const ping = (async () => ({ pid: 1 })) as never;

  test("busy-ness comes from its chat list and the workers' heartbeats", async () => {
    writeBeat(ID, "w1", { v: 1, ts: Date.now(), ev: "tool", type: "coder" });
    const managers = [
      { id: ID, name: "Fix login", status: "waiting", pid: 10 },
      { id: "dddddddd-0000-4000-8000-000000000002", name: null, status: "working", pid: 11 },
      { id: "dddddddd-0000-4000-8000-000000000003", name: null, status: "suspended", pid: null },
    ];
    expect(await busyChats(Date.now(), fake({ managers }), ping)).toEqual([
      { id: ID, name: "Fix login", workers: ["coder"] }, { id: "dddddddd-0000-4000-8000-000000000002", name: null, workers: [] },
    ]);
  });
});

test("a running background shell keeps the chat busy (bounded by the window); its end frees it", () => {
  const { r } = reg();
  r.onEvent({ type: "message", msgId: "m", text: "", toolUses: [{ id: "b1", name: "Bash", input: { command: "sleep 600", run_in_background: true } }] });
  r.onEvent({ type: "task", phase: "started", taskId: "shell1", toolUseId: "b1" });
  expect(r.list()).toEqual([]); // still not a worker
  expect(r.busy(T0 + 1000, 60_000)).toBe(true);
  expect(r.busy(T0 + 61_000, 60_000)).toBe(false); // a missed end stops counting after the window
  r.onEvent({ type: "task", phase: "notification", taskId: "shell1", status: "completed" });
  expect(r.busy(T0 + 1000, 60_000)).toBe(false);
});

describe("a host chat the owner resumed in a terminal", () => {
  let db: Database | null = null;
  afterEach(() => { resetAgentsCache(); db?.close(); db = null; });

  test("heldOutside finds the process holding a suspended chat's session; the banner and row say Running in a terminal", async () => {
    const sid = "cccccccc-0000-4000-8000-000000000001"; // test-only
    db = openDb();
    resetAgentsCache(async () => [{ sessionId: sid, pid: 777, cwd: "/repo", status: "busy", lastActivity: "2026-12-06T10:00:00.000Z" }]);
    const held = await heldOutside([{ id: "m1", sessionId: sid, pid: null }, { id: "m2", sessionId: "other", pid: null }, { id: "m3", sessionId: sid, pid: 55 }]);
    expect([...held]).toEqual([["m1", { status: "busy", lastTs: "2026-12-06T10:00:00.000Z", workers: 0 }]]);
    const rec = { status: "suspended", exit: { reason: "reaped", at: "2026-12-06T09:00:00Z" }, lastEventAt: null, createdAt: "2026-12-06T08:00:00Z", outside: held.get("m1") };
    expect(pausedNote(rec, false)).toBe("Running in a terminal. Watch it here; reply there.");
    expect(managerStatus(rec as never, Date.now())).toMatchObject({ label: "Running in a terminal" });
    expect(pausedNote({ ...rec, outside: undefined }, false)).toContain("Paused to free up room");
    resetAgentsCache(async () => [{ sessionId: sid, pid: 436, cwd: "/repo", status: "idle", guessed: true }]);
    expect([...await heldOutside([{ id: "m1", sessionId: sid, pid: null }])]).toEqual([]); // a guessed session proves nothing
  });
});
