import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { managersTick, resetLookedHost, type ManagersTickDeps } from "../src/commands/dashboard.managers.tick.ts";
import { clearStoppedByOwner, isStoppedByOwner, markStoppedByOwner } from "../src/host/host.ensure.ts";
import { BACKGROUND_RESTART, restartHostReport } from "../src/host/host.restart.ts";
import { clearRestarting, markRestarting, readLastRestart } from "../src/host/host.restart.files.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const db = null as unknown as Database; // test-only: the watcher stub never touches it
const REPORT = { ms: 2400, reattached: 5, resumed: 1, cut: 0, workLost: 0 }; // test-only
const line = (pid: number) => `dashboard: managers host started anew without the old macOS limit (pid ${pid}): Restarted in 2.4 s · 5 kept running · 1 resumed · work lost 0`;

/** No managers and an empty queue: only the look at the host can act. `held` names the limited pids. */
function world(host: number | null, held: number[]) {
  const w = { host, held: new Set(held), restarts: 0, asked: [] as number[], next: async (): Promise<{ pid: number; report: typeof REPORT } | null> => ({ pid: 900, report: REPORT }) };
  const deps: Partial<ManagersTickDeps> = {
    managerCount: () => 0,
    brainQueued: () => false,
    hostPid: () => w.host,
    isHost: () => true,
    heldBack: (pid) => (w.asked.push(pid), w.held.has(pid)),
    restart: () => (w.restarts++, w.next()),
  };
  const tick = async (readOnly = false) => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    const out = await managersTick(db, readOnly, new Date(), deps);
    const lines = log.mock.calls.map((c) => String(c[0]));
    log.mockRestore();
    return { out, lines };
  };
  const hostAsked = () => w.asked.filter((p) => p !== process.pid);
  return { w, tick, hostAsked };
}
const NOTHING = { out: null, lines: [] };

afterEach(() => {
  resetLookedHost();
  clearStoppedByOwner();
  clearRestarting();
});

describe("the dashboard tick and a host macOS holds back", () => {
  test("restarts it once and leaves the new one alone", async () => {
    const { w, tick, hostAsked } = world(100, [100]);
    expect(await tick()).toEqual({ out: null, lines: [line(900)] });
    w.host = 900; // what host.pid names now
    w.held.add(900);
    expect(await tick()).toEqual(NOTHING);
    expect(await tick()).toEqual(NOTHING);
    expect([w.restarts, hostAsked()]).toEqual([1, [100]]);
  });

  test("a dashboard that is held back itself does nothing and asks again", async () => {
    const { w, tick, hostAsked } = world(100, [100, process.pid]);
    expect(await tick()).toEqual(NOTHING);
    expect(await tick()).toEqual(NOTHING);
    expect([w.restarts, hostAsked(), w.asked.length]).toEqual([0, [], 2]);
  });

  test("a free host is asked once; a new one later is looked at again", async () => {
    const { w, tick, hostAsked } = world(100, []);
    await tick();
    await tick();
    expect([w.restarts, hostAsked()]).toEqual([0, [100]]);
    w.host = 200; // restarted from a limited chat
    w.held.add(200);
    expect(await tick()).toEqual({ out: null, lines: [line(900)] });
    expect(w.restarts).toBe(1);
  });

  test("a restart that fails is one warning and is not tried again for that host", async () => {
    const { w, tick } = world(100, [100]);
    w.next = async () => { throw new Error("no start"); };
    expect(await tick()).toEqual({ out: "managers host: no start", lines: [] });
    expect(await tick()).toEqual(NOTHING);
    expect(w.restarts).toBe(1);
  });

  test("no host, a stopped host or a read-only dashboard: nothing", async () => {
    const none = world(null, [100]);
    expect(await none.tick()).toEqual(NOTHING);
    const readOnly = world(100, [100]);
    expect(await readOnly.tick(true)).toEqual(NOTHING);
    markStoppedByOwner();
    const stopped = world(100, [100]);
    expect(await stopped.tick()).toEqual(NOTHING);
    expect([none.w.restarts, readOnly.w.restarts, stopped.w.restarts]).toEqual([0, 0, 0]);
  });

  test("while another restart is under way it does not look; the next tick does", async () => {
    const { w, tick } = world(100, [100]);
    markRestarting();
    expect(await tick()).toEqual(NOTHING);
    expect([w.restarts, w.asked]).toEqual([0, []]);
    clearRestarting();
    await tick();
    expect(w.restarts).toBe(1);
  });

  test("an owner's stop that lands while the old host ends stays in force", async () => {
    const { w, tick } = world(100, [100]);
    let outcome: unknown = "not run";
    w.next = async () =>
      (outcome = await restartHostReport({ ...BACKGROUND_RESTART, ping: async () => null, silentPid: () => 100, blocker: () => null, end: async () => markStoppedByOwner() })) as null;
    expect(await tick()).toEqual(NOTHING);
    expect([outcome, isStoppedByOwner(), readLastRestart()]).toEqual([null, true, null]);
  });
});
