import { describe, expect, test } from "bun:test";
import { deferredDashboardLine } from "../src/commands/install.command.ts";
import { clearDashboardUpdate, liveOpenShells, markDashboardUpdate, openShellsOf, pendingDashboardUpdate, restartDashboardOrDefer, type DashboardRestartDeps } from "../src/server/dashboard.update.ts";
import { createShellRegistry, type ShellPty } from "../src/server/workspace.shells.ts";
import { useTempHome } from "./test.home.ts";

// Install's dashboard step (manager decision 2): the host always restarts; the dashboard service restarts at once unless
// terminals are open in it, then the dashboard shows "Update ready" until the owner restarts it.

useTempHome();

const LINE = "Restarted in 2.4 s · 5 kept running · 1 resumed · work lost 0"; // test-only report line

/** test-only deps that record what install did. */
function fakeDeps(openShells: number | null) {
  const did: string[] = [];
  const d: DashboardRestartDeps = {
    openShells: async () => openShells,
    restart: async () => (did.push("restart"), true),
    mark: (line) => { did.push(`mark:${line}`); markDashboardUpdate(line); },
  };
  return { did, d };
}

describe("restartDashboardOrDefer", () => {
  test("no open terminals: the service restarts at once and an old marker is cleared", async () => {
    markDashboardUpdate("old");
    const { did, d } = fakeDeps(0);
    expect(await restartDashboardOrDefer(LINE, d)).toEqual({ serviceRestarted: true, openShells: 0 });
    expect(did).toEqual(["restart"]);
    expect(pendingDashboardUpdate(0)).toBeNull();
  });

  test("an older dashboard that can't count its terminals (the first upgrade): unknown, so it is deferred, not cut", async () => {
    expect(openShellsOf(200, { state: "idle", at: null })).toBeNull(); // the old restart status: no supervised/openShells
    expect(openShellsOf(404, null)).toBeNull();
    expect(openShellsOf(200, { supervised: false, openShells: 3 })).toBe(0); // hand-run: install never restarts it
    expect(openShellsOf(200, { supervised: true, openShells: 2 })).toBe(2);
    const { did, d } = fakeDeps(null);
    expect(await restartDashboardOrDefer(LINE, d)).toEqual({ serviceRestarted: false, openShells: null });
    expect(did).toEqual([`mark:${LINE}`]);
    expect(deferredDashboardLine(null)).toContain("can't say whether terminals are open");
    clearDashboardUpdate();
  });

  test("open terminals: no service restart; the marker carries the host line for the dashboard", async () => {
    const { did, d } = fakeDeps(2);
    expect(await restartDashboardOrDefer(LINE, d)).toEqual({ serviceRestarted: false, openShells: 2 });
    expect(did).toEqual([`mark:${LINE}`]);
    expect(pendingDashboardUpdate(0)).toMatchObject({ hostLine: LINE });
    clearDashboardUpdate();
  });
});

describe("the update marker", () => {
  test("pending only when written after this dashboard started: a restarted dashboard no longer shows it", () => {
    expect(pendingDashboardUpdate()).toBeNull();
    const at = new Date("2026-12-14T10:00:00Z"); // test-only
    markDashboardUpdate(null, at);
    expect(pendingDashboardUpdate(at.getTime() - 1)).toEqual({ at: at.toISOString(), hostLine: null });
    expect(pendingDashboardUpdate(at.getTime() + 1)).toBeNull();
    clearDashboardUpdate();
  });
});

describe("counting open terminals", () => {
  test("with no dashboard running there is nothing to keep: 0", async () => {
    expect(await liveOpenShells()).toBe(0);
  });

  test("the registry counts running shells over every root; an exited one is not open", () => {
    const exits: (() => void)[] = [];
    const pty = (): ShellPty => ({
      pid: 0, onData: () => {}, onExit: (cb: (e: { code: number | null; signal: string | null }) => void) => void exits.push(() => cb({ code: 0, signal: null })),
      write: () => true, resize: () => {}, snapshot: () => ({ data: new Uint8Array(), cols: 1, rows: 1 }), stop: async () => {},
    }) as unknown as ShellPty;
    const reg = createShellRegistry(pty);
    reg.start("/a");
    reg.start("/b");
    expect(reg.openCount()).toBe(2);
    exits[0]!();
    expect(reg.openCount()).toBe(1);
  });

  test("install's note names the count", () => {
    expect(deferredDashboardLine(1)).toBe("Dashboard not restarted: 1 terminal is open in it. Use Restart dashboard in the app when they are done.");
    expect(deferredDashboardLine(2)).toContain("2 terminals are open");
  });
});
