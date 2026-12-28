import type { Database } from "bun:sqlite";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { managersTick, resetStoppedNote } from "../src/commands/dashboard.managers.tick.ts";
import { hostCommand, restartDeps, restartEngine } from "../src/commands/host.command.ts";
import { HOST_SESSION_ENV } from "../src/host/host.owned.ts";
import { HostDownError } from "../src/host/host.client.ts";
import { clearStoppedByOwner, ensureHost, isStoppedByOwner, markStoppedByOwner } from "../src/host/host.ensure.ts";
import { ensureHostDir, hostEnsureLockPath, hostPidPath, hostStartsPath, hostStoppedPath } from "../src/host/host.paths.ts";
import { withFileLock } from "../src/storage/file.lock.ts";
import { closeMenu } from "../src/web/components/manager.session.header.tsx";
import { HostDown } from "../src/web/components/manager.session.states.tsx";
import { HostDownPanel } from "../src/web/components/managers.states.tsx";
import { HostDownCard } from "../src/web/components/workspace.states.tsx";
import { shouldAutoStart } from "../src/web/lib/host.autostart.ts";
import { ManagersApiError } from "../src/web/lib/managers.client.ts";
import { useTempHome } from "./test.home.ts";
import { expectMode } from "./test.platform.ts";

useTempHome();
const noop = () => {};
const db = null as unknown as Database; // test-only: the watcher stub never touches it

const REPORT = { ms: 2400, reattached: 5, resumed: 1, cut: 0, workLost: 0 }; // test-only
const noHelper = async () => { throw new Error("must not use the helper"); };

describe("host restart (Restart Engine)", () => {
  test("restarts a running host, then the dashboard service", async () => {
    const calls: string[] = [];
    const r = await restartEngine({
      restartHost: async () => (calls.push("host"), { pid: 42, report: REPORT }),
      startHost: async () => { throw new Error("must not start a second host"); },
      restartDashboard: async (line: string) => (calls.push(`service: ${line}`), { serviceRestarted: true, openShells: 0 }),
      viaHelper: noHelper,
    }, {});
    expect(r).toEqual({ pid: 42, report: REPORT, serviceRestarted: true, openShells: 0 });
    expect(calls).toEqual(["host", "service: Restarted in 2.4 s · 5 kept running · 1 resumed · work lost 0"]);
  });

  test("`host restart --json` prints the new pid, the report and whether the service restarted", async () => {
    const saved = { ...restartDeps };
    Object.assign(restartDeps, { restartHost: async () => ({ pid: 99, report: REPORT }), startHost: async () => ({ started: true, pid: 1 }), restartDashboard: async () => ({ serviceRestarted: true, openShells: 0 }) });
    const lines: string[] = [];
    const log = spyOn(console, "log").mockImplementation((l: string) => void lines.push(l));
    const marker = process.env[HOST_SESSION_ENV];
    delete process.env[HOST_SESSION_ENV]; // the suite may itself run inside a host chat
    try {
      expect(await hostCommand.run(["restart", "--json"])).toBe(0);
    } finally {
      log.mockRestore();
      Object.assign(restartDeps, saved);
      if (marker !== undefined) process.env[HOST_SESSION_ENV] = marker;
    }
    expect(lines.map((l) => JSON.parse(l))).toEqual([{ restarted: true, pid: 99, report: REPORT, serviceRestarted: true, openShells: 0 }]);
  });

  test("inside a chat the host runs, a detached helper does the restart (no refusal)", async () => {
    const calls: string[] = [];
    const d = { restartHost: async () => (calls.push("host"), { pid: 1, report: REPORT }), startHost: async () => ({ started: true, pid: 1 }), restartDashboard: async () => (calls.push("service"), { serviceRestarted: true, openShells: 0 }),
      viaHelper: async () => (calls.push("helper"), { pid: 3, report: REPORT, serviceRestarted: false, openShells: 2 }) };
    expect(await restartEngine(d, { [HOST_SESSION_ENV]: "6f1f3c2e-8a4b-4f6d-9c1e-2b7a5d3e4f10" })).toEqual({ pid: 3, report: REPORT, serviceRestarted: false, openShells: 2 });
    expect(calls).toEqual(["helper"]);
  });

  test("starts the host when none ran; no service means the hand-started dashboard stays", async () => {
    const r = await restartEngine({ restartHost: async () => null, startHost: async () => ({ started: true, pid: 7 }), restartDashboard: async () => ({ serviceRestarted: false, openShells: 0 }), viaHelper: noHelper }, {});
    expect(r).toEqual({ pid: 7, report: { ms: 0, reattached: 0, resumed: 0, cut: 0, workLost: 0 }, serviceRestarted: false, openShells: 0 });
  });
});

describe("host stop marker", () => {
  beforeEach(resetStoppedNote); // the once-per-stop note is module state; another file's tick may have set it
  test("`host stop` writes stopped-by-owner (0600, ISO time) even before the shutdown ask", async () => {
    const log = spyOn(console, "log").mockImplementation(noop);
    expect(await hostCommand.run(["stop"])).toBe(0); // no host running here
    log.mockRestore();
    expect(isStoppedByOwner()).toBe(true);
    expectMode(hostStoppedPath(), 0o600);
    expect(new Date(readFileSync(hostStoppedPath(), "utf8").trim()).toISOString()).toBe(readFileSync(hostStoppedPath(), "utf8").trim());
  });

  test("a background ensure (explicit: false) leaves the host down and spawns nothing", async () => {
    markStoppedByOwner();
    expect(await ensureHost({ allowStart: true, explicit: false })).toEqual({ started: false, pid: 0, stoppedByOwner: true });
    expect([existsSync(hostStartsPath()), existsSync(hostPidPath())]).toEqual([false, false]);
    expect(isStoppedByOwner()).toBe(true);
  });

  test("a stop that lands while a background ensure waits for the lock: still nothing cleaned or spawned", async () => {
    ensureHostDir();
    writeFileSync(hostPidPath(), "999999999\n"); // a dead host's file: cleaning would remove it
    let ensured: ReturnType<typeof ensureHost> | undefined;
    await withFileLock(hostEnsureLockPath(), async () => {
      ensured = ensureHost({ allowStart: true, explicit: false });
      await Bun.sleep(300); // past its first check
      markStoppedByOwner();
    });
    const r = await ensured!.catch((e: unknown) => e);
    if (!(r instanceof Error) && (r as { started: boolean }).started) process.kill((r as { pid: number }).pid, "SIGTERM"); // a failing run leaves no host
    expect(r).toEqual({ started: false, pid: 0, stoppedByOwner: true });
    expect([existsSync(hostStartsPath()), existsSync(hostPidPath())]).toEqual([false, true]);
  });

  test("an explicit ensure clears the marker before it tries to start", async () => {
    markStoppedByOwner();
    const err = await ensureHost({ allowStart: false, explicit: true }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HostDownError);
    expect(isStoppedByOwner()).toBe(false);
    clearStoppedByOwner(); // idempotent
  });

  test("the dashboard tick passes explicit: false, stays quiet and skips the watcher; logs one info line", async () => {
    const seen: unknown[] = [];
    let watcher = 0;
    const deps = {
      managerCount: () => 2,
      ensure: (async (o: unknown) => (seen.push(o), { started: false, pid: 0, stoppedByOwner: true })) as never,
      watcher: async () => (watcher++, {}),
    };
    const log = spyOn(console, "log").mockImplementation(noop);
    expect(await managersTick(db, false, new Date(), deps)).toBeNull();
    expect(await managersTick(db, false, new Date(), deps)).toBeNull();
    const lines = log.mock.calls.length;
    log.mockRestore();
    expect(seen).toEqual([{ allowStart: true, explicit: false }, { allowStart: true, explicit: false }]);
    expect([watcher, lines]).toEqual([0, 1]);
  });
});

describe("UI: Host stopped by you", () => {
  const stopped = new ManagersApiError("GET", "/api/managers", 503, "host is not running", true, true);

  test("the 503 flag survives into ManagersApiError, and a stop disables auto-start", () => {
    expect(stopped.stoppedByOwner).toBe(true);
    const base = { hostDown: true, canWrite: true, autoTried: false, managerCount: 2 };
    expect(shouldAutoStart(base)).toBe(true);
    expect(shouldAutoStart({ ...base, stoppedByOwner: true })).toBe(false);
  });

  test("the managers panel and the session page say so and offer Start host", () => {
    const panel = renderToStaticMarkup(createElement(HostDownPanel, { cause: "x", canWrite: true, busy: false, onStart: noop, stoppedByOwner: true }));
    expect(panel).toContain("Host stopped by you");
    expect(panel).toContain("Start host");
    const session = renderToStaticMarkup(createElement(HostDown, { cause: "x", canStart: true, onStarted: noop, stoppedByOwner: true }));
    expect(session).toContain("Host stopped by you");
    expect(session).toContain("Start host");
    expect(renderToStaticMarkup(createElement(HostDownPanel, { cause: "x", canWrite: true, busy: false, onStart: noop }))).not.toContain("stopped by you");
  });

  test("every host-down card offers Reload next to Start; read-only shows no button", () => {
    expect(renderToStaticMarkup(createElement(HostDownPanel, { cause: "x", canWrite: true, busy: false, onStart: noop }))).toContain(">Reload</button>");
    expect(renderToStaticMarkup(createElement(HostDownPanel, { cause: "x", canWrite: false, busy: false, onStart: noop }))).not.toContain("<button");
    expect(renderToStaticMarkup(createElement(HostDown, { cause: "x", canStart: true, onStarted: noop }))).toContain(">Reload</button>");
    const card = renderToStaticMarkup(createElement(HostDownCard, { cause: "x", canStart: true, onStarted: noop }));
    expect(card).toContain(">Start Claude</button>");
    expect(card).toContain(">Reload</button>");
  });
});

describe("session header menu", () => {
  test("closeMenu hides the popover, then runs the action", () => {
    const order: string[] = [];
    const popover = { hidePopover: () => order.push("hide") };
    const target = { closest: (sel: string) => (sel === "[popover]" ? popover : null) };
    closeMenu({ currentTarget: target as unknown as Element }, () => order.push("action"));
    expect(order).toEqual(["hide", "action"]);
  });
});
