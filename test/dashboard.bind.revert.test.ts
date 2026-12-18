import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { applyConfig } from "../src/config/config.apply.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { dashboardCommand } from "../src/commands/dashboard.command.ts";
import { armPending, BIND_CONFIRM_MS, BIND_MAX_WAIT_MS, clearPending, confirmPending, readPending } from "../src/server/dashboard.bind.pending.ts";
import { revertDeps, revertOnStartFailure, revertPending, watchPending, type WatchDeps } from "../src/server/dashboard.bind.revert.ts";
import { RESTART_EXIT_CODE, SUPERVISED_ENV } from "../src/service/service.units.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const db = undefined as never; // plain settings never touch the database
const OLD = { host: "127.0.0.1", port: 5757 }; // test-only
const NEW = { host: "0.0.0.0", port: 5858 }; // test-only
const T0 = 1_000_000;

const real = { ...revertDeps };
let resets = 0;
beforeEach(() => {
  resets = 0;
  revertDeps.sleep = async () => undefined;
  revertDeps.resetFailed = async () => void resets++;
});
afterEach(() => void Object.assign(revertDeps, real));

/** The saved config as the new address, which is what the dashboard would start on after "Apply now". */
const saveNew = () => applyConfig((c) => ({ ...c, dashboardHost: NEW.host, dashboardPort: NEW.port }));

describe("revert", () => {
  test("puts the old address and port back in config.json, leaves a note, clears systemd's counter", async () => {
    await saveNew();
    armPending(OLD, NEW, T0);
    expect(await revertPending(db, "not confirmed", T0 + BIND_CONFIRM_MS)).toBe("reverted");
    const c = await loadConfig();
    expect(c.dashboardHost).toBe(OLD.host);
    expect(c.dashboardPort).toBe(OLD.port);
    expect(readPending()).toMatchObject({ result: "reverted", reason: "not confirmed" });
    expect(resets).toBe(1);
  });

  test("a revert that fails once is retried", async () => {
    await saveNew();
    armPending(OLD, NEW, T0);
    let calls = 0;
    const apply = revertDeps.apply;
    revertDeps.apply = async (d, k, v) => { if (calls++ === 0) throw new Error("disk busy"); await apply(d, k, v); };
    expect(await revertPending(db, "x")).toBe("reverted");
    expect((await loadConfig()).dashboardPort).toBe(OLD.port);
  });

  test("when the old values can't be saved, the defaults are, and the note says so", async () => {
    await saveNew();
    armPending({ host: "127.0.0.1", port: 6000 }, NEW);
    const apply = revertDeps.apply;
    revertDeps.apply = async (d, k, v) => { if (v !== null) throw new Error("refused"); await apply(d, k, v); }; // only a reset works
    expect(await revertPending(db, "x")).toBe("defaults");
    const c = await loadConfig();
    expect(c.dashboardHost).toBeUndefined();
    expect(c.dashboardPort).toBeUndefined();
    expect(readPending()?.reason).toContain("defaults");
  });

  test("when nothing works, the marker is removed so the next start doesn't revert (and exit) forever", async () => {
    armPending(OLD, NEW);
    revertDeps.apply = async () => { throw new Error("config unwritable"); };
    expect(await revertPending(db, "x")).toBe("failed");
    expect(readPending()).toBeNull();
    expect(await revertPending(db, "x")).toBe("none");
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

function fakeWatch(now: number, supervised = true) {
  const f = { timers: [] as { fn: () => void; ms: number }[], exits: [] as number[] };
  const deps: WatchDeps = { exit: (c) => void f.exits.push(c), setTimer: (fn, ms) => (f.timers.push({ fn, ms }), () => undefined), now: () => now, supervised: () => supervised };
  return { f, deps };
}

describe("watchPending", () => {
  test("30 s from serving with no confirm: reverts and exits 75", async () => {
    await saveNew();
    armPending(OLD, NEW, T0);
    const { f, deps } = fakeWatch(T0 + 20_000); // the new dashboard serves 20 s after Apply now
    watchPending(db, deps);
    expect(f.timers[0]!.ms).toBe(BIND_CONFIRM_MS);
    f.timers[0]!.fn();
    await Bun.sleep(50);
    expect(f.exits).toEqual([RESTART_EXIT_CODE]);
    expect((await loadConfig()).dashboardHost).toBe(OLD.host);
  });

  test("a revert that fails everywhere still exits 75, and the marker is gone", async () => {
    armPending(OLD, NEW, T0);
    revertDeps.apply = async () => { throw new Error("config unwritable"); };
    const { f, deps } = fakeWatch(T0 + 10);
    watchPending(db, deps);
    f.timers[0]!.fn();
    await Bun.sleep(50);
    expect(f.exits).toEqual([RESTART_EXIT_CODE]);
    expect(readPending()).toBeNull();
  });

  test("a dashboard started by hand reverts but does not exit", async () => {
    await saveNew();
    armPending(OLD, NEW, T0);
    const { f, deps } = fakeWatch(T0 + 10, false);
    watchPending(db, deps);
    f.timers[0]!.fn();
    await Bun.sleep(50);
    expect(f.exits).toEqual([]);
    expect((await loadConfig()).dashboardPort).toBe(OLD.port);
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

  test("past the hard bound (the dashboard kept dying) it reverts at once", () => {
    armPending(OLD, NEW, T0);
    const { f, deps } = fakeWatch(T0 + 2 * BIND_MAX_WAIT_MS);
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

describe("dashboard start failure while a change waits", () => {
  test("the port is taken: the old address is saved back and the command returns 75", async () => {
    const taken = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("x") }); // ephemeral port that stays busy
    const supervised = process.env[SUPERVISED_ENV];
    process.env[SUPERVISED_ENV] = "1";
    try {
      await applyConfig((c) => ({ ...c, dashboardHost: "127.0.0.1", dashboardPort: taken.port }));
      armPending({ host: "127.0.0.1", port: 5757 }, { host: "127.0.0.1", port: taken.port! });
      expect(await dashboardCommand.run([])).toBe(RESTART_EXIT_CODE);
      expect((await loadConfig()).dashboardPort).toBe(5757);
      expect(readPending()?.result).toBe("reverted");
    } finally {
      taken.stop(true);
      // In place: assigning a new object to process.env detaches it from the real environment for every later file in this
      // process (a later `process.env.TZ = ...` then no longer changes the zone).
      if (supervised === undefined) delete process.env[SUPERVISED_ENV];
      else process.env[SUPERVISED_ENV] = supervised;
    }
  });
});
