import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { restartEngine } from "../src/commands/host.command.ts";
import { openDb } from "../src/db/db.schema.ts";
import { busyText, waitIdle, type BusyChat } from "../src/host/host.busy.ts";
import { heldOutside, resetAgentsCache } from "../src/server/managers.service.ts";
import { managerStatus } from "../src/web/lib/managers.status.ts";
import { pausedNote } from "../src/web/lib/workspace.model.ts";
import { reg, T0 } from "./workers.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

// `host restart` / install refuse to cut busy chats; a background shell keeps a chat busy; a session the owner resumed
// in a terminal reads "Running in a terminal", not "Paused".

useTempHome();
const BUSY: BusyChat[] = [{ id: "aaaaaaaa-0000-4000-8000-000000000001", name: "Fix login", workers: ["coder", "tester"] }]; // test-only
const deps = (busy: BusyChat[], calls: string[]) => ({
  restartHost: async () => (calls.push("restart"), 4242), startHost: async () => ({ pid: 1 }), restartService: async () => false,
  busyChats: async () => busy, waitIdle: async () => (calls.push("wait"), [] as BusyChat[]),
});

describe("host restart while chats are busy", () => {
  test("refused, naming the chats and their workers; --force restarts; --when-idle waits first", async () => {
    const calls: string[] = [];
    const refused = restartEngine(deps(BUSY, calls), {});
    await expect(refused).rejects.toThrow('refused, 1 chat is busy: "Fix login" (workers: coder, tester)');
    expect(calls).toEqual([]);
    expect((await restartEngine(deps(BUSY, calls), {}, { force: true })).pid).toBe(4242);
    expect(calls).toEqual(["restart"]);
    await restartEngine(deps(BUSY, calls), {}, { whenIdle: true });
    expect(calls).toEqual(["restart", "wait", "restart"]);
  });

  test("waitIdle polls until idle and gives up at its bound", async () => {
    let n = 0;
    const slept: number[] = [];
    expect(await waitIdle(async () => (++n < 3 ? BUSY : []), 60_000, 10, async (ms) => void slept.push(ms))).toEqual([]);
    expect(slept).toEqual([10, 10]);
    expect(await waitIdle(async () => BUSY, 5, 10, async () => {})).toEqual(BUSY);
    expect(busyText([...BUSY, { id: "bbbbbbbb-1", name: null, workers: [] }])).toBe('2 chats are busy: "Fix login" (workers: coder, tester); bbbbbbbb');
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
  });
});
