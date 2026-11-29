import type { Database } from "bun:sqlite";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { managersTick, resetStoppedNote } from "../src/commands/dashboard.managers.tick.ts";
import { hostCommand } from "../src/commands/host.command.ts";
import { HostDownError } from "../src/host/host.client.ts";
import { clearStoppedByOwner, ensureHost, isStoppedByOwner, markStoppedByOwner } from "../src/host/host.ensure.ts";
import { hostPidPath, hostStartsPath, hostStoppedPath } from "../src/host/host.paths.ts";
import { closeMenu } from "../src/web/components/manager.session.header.tsx";
import { HostDown } from "../src/web/components/manager.session.states.tsx";
import { HostDownPanel } from "../src/web/components/managers.states.tsx";
import { shouldAutoStart } from "../src/web/lib/host.autostart.ts";
import { ManagersApiError } from "../src/web/lib/managers.client.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const noop = () => {};
const db = null as unknown as Database; // test-only: the watcher stub never touches it

describe("host stop marker", () => {
  beforeEach(resetStoppedNote); // the once-per-stop note is module state; another file's tick may have set it
  test("`host stop` writes stopped-by-owner (0600, ISO time) even before the shutdown ask", async () => {
    const log = spyOn(console, "log").mockImplementation(noop);
    expect(await hostCommand.run(["stop"])).toBe(0); // no host running here
    log.mockRestore();
    expect(isStoppedByOwner()).toBe(true);
    expect(statSync(hostStoppedPath()).mode & 0o777).toBe(0o600);
    expect(new Date(readFileSync(hostStoppedPath(), "utf8").trim()).toISOString()).toBe(readFileSync(hostStoppedPath(), "utf8").trim());
  });

  test("a background ensure (explicit: false) leaves the host down and spawns nothing", async () => {
    markStoppedByOwner();
    expect(await ensureHost({ allowStart: true, explicit: false })).toEqual({ started: false, pid: 0, stoppedByOwner: true });
    expect([existsSync(hostStartsPath()), existsSync(hostPidPath())]).toEqual([false, false]);
    expect(isStoppedByOwner()).toBe(true);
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
