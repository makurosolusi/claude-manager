import { describe, expect, test } from "bun:test";
import { statSync } from "node:fs";
import { join } from "node:path";
import { hostDir } from "../src/host/host.paths.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { applyConfig } from "../src/config/config.apply.ts";
import { armPending, BIND_CONFIRM_MS, clearPending, confirmPending, livePending, pendingView, readPending, revertOnStartFailure, revertPending, watchPending, type WatchDeps } from "../src/server/dashboard.bind.pending.ts";
import { RESTART_EXIT_CODE } from "../src/service/service.units.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const db = undefined as never; // plain settings never touch the database
const OLD = { host: "127.0.0.1", port: 5757 }; // test-only
const NEW = { host: "0.0.0.0", port: 5858 }; // test-only
const T0 = 1_000_000;

/** The saved config as the new address, which is what the dashboard would start on after "Apply now". */
const saveNew = () => applyConfig((c) => ({ ...c, dashboardHost: NEW.host, dashboardPort: NEW.port }));

describe("pending bind marker", () => {
  test("arm writes a 0600 file with a nonce and a 30 s deadline", () => {
    const p = armPending(OLD, NEW, T0);
    expect(p.deadline).toBe(T0 + BIND_CONFIRM_MS);
    expect(p.nonce).toMatch(/^[0-9a-f-]{36}$/);
    expect(statSync(join(hostDir(), "dashboard-bind.json")).mode & 0o777).toBe(0o600);
    expect(readPending()).toEqual(p);
  });

  test("confirm needs the matching nonce, before the deadline", () => {
    const p = armPending(OLD, NEW, T0);
    expect(confirmPending("wrong", T0 + 1)).toBe(false);
    expect(confirmPending(undefined, T0 + 1)).toBe(false);
    expect(livePending(T0 + 1)).not.toBeNull();
    expect(confirmPending(p.nonce, T0 + BIND_CONFIRM_MS + 1)).toBe(false); // too late
    expect(confirmPending(p.nonce, T0 + 1)).toBe(true);
    expect(readPending()).toBeNull();
    expect(confirmPending(p.nonce, T0 + 2)).toBe(false); // used once
  });

  test("a confirm with nothing pending is refused", () => {
    expect(confirmPending("anything")).toBe(false);
  });

  test("the session view hands the nonce only to a dashboard that started after arming", () => {
    const p = armPending(OLD, NEW, T0);
    expect(pendingView(T0 + 1, T0 - 1).pendingBind).toBeNull(); // the old process, still running
    expect(pendingView(T0 + 1, T0 + 5).pendingBind).toEqual({ nonce: p.nonce, next: NEW, deadline: p.deadline });
    expect(pendingView(p.deadline + 1, T0 + 5).pendingBind).toBeNull();
  });

  test("an unreadable marker is dropped, not fatal", async () => {
    armPending(OLD, NEW); // makes the dir; then corrupt the file
    await Bun.write(join(hostDir(), "dashboard-bind.json"), "{nope");
    expect(readPending()).toBeNull();
    expect(readPending()).toBeNull(); // and it is gone
  });
});

describe("revert", () => {
  test("puts the old address and port back in config.json and leaves a note", async () => {
    await saveNew();
    armPending(OLD, NEW, T0);
    await revertPending(db, "not confirmed", T0 + BIND_CONFIRM_MS);
    const c = await loadConfig();
    expect(c.dashboardHost).toBe(OLD.host);
    expect(c.dashboardPort).toBe(OLD.port);
    const view = pendingView(T0 + BIND_CONFIRM_MS + 1, T0 + 5);
    expect(view.pendingBind).toBeNull();
    expect(view.bindReverted).toEqual({ previous: OLD, attempted: NEW, reason: "not confirmed" });
    expect(pendingView(T0 + 11 * 60_000, T0 + 5).bindReverted).toBeNull(); // the note expires
    expect(confirmPending(readPending()!.nonce, T0 + 1)).toBe(false); // a reverted change can't be confirmed
  });

  test("start failure reverts once; with nothing pending it does nothing", async () => {
    expect(await revertOnStartFailure(db, new Error("EADDRINUSE"))).toBe(false);
    await saveNew();
    armPending(OLD, NEW);
    expect(await revertOnStartFailure(db, new Error("EADDRINUSE"))).toBe(true);
    expect((await loadConfig()).dashboardPort).toBe(OLD.port);
    expect(readPending()?.reason).toContain("EADDRINUSE");
    expect(await revertOnStartFailure(db, new Error("again"))).toBe(false); // no loop: the second failure surfaces
  });
});

function fakeWatch(now: number) {
  const f = { timers: [] as { fn: () => void; ms: number }[], exits: [] as number[], cancelled: 0 };
  const deps: WatchDeps = { exit: (c) => void f.exits.push(c), setTimer: (fn, ms) => (f.timers.push({ fn, ms }), () => void f.cancelled++), now: () => now };
  return { f, deps };
}

describe("watchPending", () => {
  test("no confirm by the deadline: reverts and exits 75", async () => {
    await saveNew();
    armPending(OLD, NEW, T0);
    const { f, deps } = fakeWatch(T0 + 10);
    watchPending(db, deps);
    expect(f.timers[0]!.ms).toBe(BIND_CONFIRM_MS - 10);
    f.timers[0]!.fn();
    await Bun.sleep(50);
    expect(f.exits).toEqual([RESTART_EXIT_CODE]);
    expect((await loadConfig()).dashboardHost).toBe(OLD.host);
  });

  test("a confirm before the deadline makes the timer a no-op", async () => {
    await saveNew();
    const p = armPending(OLD, NEW, T0);
    const { f, deps } = fakeWatch(T0 + 10);
    watchPending(db, deps);
    expect(confirmPending(p.nonce, T0 + 20)).toBe(true);
    f.timers[0]!.fn();
    await Bun.sleep(50);
    expect(f.exits).toEqual([]);
    expect((await loadConfig()).dashboardPort).toBe(NEW.port);
  });

  test("a deadline already past (the dashboard died while waiting) reverts at once", () => {
    armPending(OLD, NEW, T0);
    const { f, deps } = fakeWatch(T0 + 10 * BIND_CONFIRM_MS);
    watchPending(db, deps);
    expect(f.timers[0]!.ms).toBe(0);
  });

  test("nothing pending: no timer", () => {
    clearPending();
    const { f, deps } = fakeWatch(T0);
    watchPending(db, deps);
    expect(f.timers).toHaveLength(0);
  });
});
