import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { commands } from "../src/commands/commands.registry.ts";
import { formatUptime, hostCommand, stopWait } from "../src/commands/host.command.ts";
import { HostDownError, hostCall, pingHost } from "../src/host/host.client.ts";
import { runDaemon } from "../src/host/host.daemon.ts";
import { guardHandlers } from "../src/host/host.dispatch.ts";
import { ensureHost, HOST_SOURCE_ERROR, hostSpawnArgv } from "../src/host/host.ensure.ts";
import { ensureHostDir, hostLogPath, hostPidPath, hostSockPath, hostStatePath } from "../src/host/host.paths.ts";
import type { HandlerContext } from "../src/host/host.socket.ts";
import { emptyState, flushState, loadState, loadStateOrRecover, readPid, saveStateDebounced, writeStarts } from "../src/host/host.state.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { useTempHome } from "./test.home.ts";
import { expectMode, isWin } from "./test.platform.ts";

const ctx = useTempHome();
const REPO = join(import.meta.dir, "..");
const spawned: number[] = [];
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false; // ESRCH: gone
  }
};
afterAll(() => {
  for (const pid of spawned) if (alive(pid)) process.kill(pid, "SIGKILL");
});

async function run(...args: string[]): Promise<string> {
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    await hostCommand.run(args);
    return log.mock.calls.map((c) => String(c[0])).join("\n");
  } finally {
    log.mockRestore();
  }
}

/** A pid that certainly belongs to no process any more. */
async function deadPid(): Promise<number> {
  const p = Bun.spawn([process.execPath, "-e", ""], { stdout: "ignore", stderr: "ignore" });
  await p.exited;
  return p.pid;
}

describe("host daemon (in process)", () => {
  test("single instance: a second daemon is refused with the running pid; ensureHost reports it without starting", async () => {
    const d = await runDaemon({ onShutdown: () => {} });
    try {
      expect(readPid()).toBe(process.pid);
      expectMode(hostSockPath(), 0o600);
      expectMode(join(ctx.app, "host"), 0o700);
      const second = await runDaemon().catch((e: unknown) => e);
      expect(second).toBeInstanceOf(CliError);
      expect((second as CliError).message).toContain(`already running (pid ${process.pid})`);
      expect(await ensureHost({ allowStart: true })).toEqual({ started: false, pid: process.pid });
    } finally {
      await d.shutdown("test");
    }
  });

  test("status and stop: stop calls onShutdown, then the socket and pid file are gone", async () => {
    let suspended = 0;
    const managers = [{ id: "m1" }, { id: "m2" }] as ManagerRecord[];
    const d = await runDaemon({ managers: () => managers, onShutdown: () => void suspended++ });
    expect(await run("status")).toMatch(new RegExp(`^host running · pid ${process.pid} · up \\d+s · 2 managers$`));
    expect(JSON.parse(await run("status", "--json"))).toMatchObject({ running: true, pid: process.pid, managers: 2 });
    // The daemon runs in this process, so "pid exited" is stood in by its pid file going away.
    const orig = stopWait.isAlive;
    stopWait.isAlive = () => existsSync(hostPidPath());
    try {
      expect(await run("stop")).toBe(`host stopped (pid ${process.pid}); managers suspended`);
    } finally {
      stopWait.isAlive = orig;
    }
    await d.closed;
    expect(suspended).toBe(1);
    expect(existsSync(hostSockPath())).toBe(false);
    expect(existsSync(hostPidPath())).toBe(false);
    expect(await run("status")).toBe("host not running");
    expect(await run("stop")).toBe("host not running");
  });

  test("stop reports stopped only after the host pid exits; on timeout it names the pid and a hint", async () => {
    const d = await runDaemon({});
    const saved = { ...stopWait };
    try {
      let probes = 0;
      stopWait.isAlive = () => ++probes < 4; // still alive for three polls after the listener closed
      expect(await run("stop")).toBe(`host stopped (pid ${process.pid}); managers suspended`);
      expect(probes).toBe(4);
    } finally {
      Object.assign(stopWait, saved);
      await d.shutdown("test");
    }
    const d2 = await runDaemon({});
    try {
      Object.assign(stopWait, { isAlive: () => true, timeoutMs: 200 });
      const err = await Promise.resolve(hostCommand.run(["stop"])).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(CliError);
      expect((err as CliError).message).toContain(`host pid ${process.pid} is still stopping`);
      expect((err as CliError).message).toContain("host status");
    } finally {
      Object.assign(stopWait, saved);
      await d2.shutdown("test");
    }
  });

  test("injected handlers answer; ping and shutdown stay the daemon's own", async () => {
    const d = await runDaemon({ handlers: { list: () => ({ managers: [{ id: "x" } as ManagerRecord] }) } });
    try {
      expect(await hostCall({ verb: "list", args: {} })).toEqual({ managers: [{ id: "x" }] });
      expect(await pingHost()).toMatchObject({ pid: process.pid, managers: 0 });
    } finally {
      await d.shutdown("test");
    }
  });

  test("stale pid and socket files from a dead host are cleaned up", async () => {
    ensureHostDir();
    // A Windows host pipe leaves no file behind, so only the pid file is stale there.
    const staleSock = () => void (isWin || writeFileSync(hostSockPath(), ""));
    writeFileSync(hostPidPath(), `${await deadPid()}\n`);
    staleSock();
    const down = await ensureHost({ allowStart: false }).catch((e: unknown) => e);
    expect(down).toBeInstanceOf(HostDownError);
    expect(existsSync(hostPidPath())).toBe(false);
    if (!isWin) expect(existsSync(hostSockPath())).toBe(false);

    writeFileSync(hostPidPath(), `${await deadPid()}\n`);
    staleSock();
    const d = await runDaemon();
    expect(readPid()).toBe(process.pid);
    if (!isWin) expect(statSync(hostSockPath()).isSocket()).toBe(true); // Windows: stat of a socket fails with EACCES
    await d.shutdown("test");
  });

  test("restart cap: a 4th start within 60 s throws HostDownError naming the last cause", async () => {
    ensureHostDir();
    const now = Date.now();
    writeStarts([now - 30_000, now - 20_000, now - 10_000].map((t) => new Date(t).toISOString()));
    writeFileSync(hostLogPath(), "2026-11-28T00:00:00Z started\nerror: boom while binding\n(set CLAUDE_MANAGER_DEBUG=1 for details)\n");
    const err = await ensureHost({ allowStart: true }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HostDownError);
    expect((err as Error).message).toContain("restart cap reached (3 starts in 60 s");
    expect((err as Error).message).toContain("Last cause: error: boom while binding");
    expect((err as Error).cause).toBeInstanceOf(Error);
  });

  test("while shutting down, mutating verbs are a 409 and reads still answer", async () => {
    let stopping = false;
    const h = guardHandlers({ start: () => ({ id: "x" }) as never, list: () => ({ managers: [] }) }, () => stopping);
    const ctx = {} as HandlerContext;
    expect(await h.start!({ cwd: "/" }, ctx)).toEqual({ id: "x" } as never);
    stopping = true;
    const err = (() => {
      try {
        h.start!({ cwd: "/" }, ctx);
      } catch (e) {
        return e;
      }
    })();
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).reason).toBe("conflict");
    expect((err as CliError).message).toBe("host is shutting down");
    expect(await h.list!({}, ctx)).toEqual({ managers: [] });
  });

  test("a state save that fails at shutdown is logged and the daemon still closes", async () => {
    const d = await runDaemon({ onShutdown: () => {} });
    mkdirSync(join(hostStatePath(), "blocker"), { recursive: true }); // a directory: the atomic rename onto it fails
    saveStateDebounced(emptyState(), 60_000);
    await d.shutdown("test");
    await d.closed;
    expect(existsSync(hostPidPath())).toBe(false);
    expect(existsSync(hostSockPath())).toBe(false);
    expect(readFileSync(hostLogPath(), "utf8")).toContain("shutdown: saving state failed");
  });

  test("a manager stop that never ends times out: what is left is killed, state is saved, the daemon closes; onStopping runs before the socket closes", async () => {
    const order: string[] = [];
    const d = await runDaemon({
      onStopping: () => void order.push(`stopping, socket ${existsSync(hostSockPath())}`),
      onShutdown: () => (order.push("onShutdown"), new Promise<void>(() => {})),
      onForceStop: () => void order.push("onForceStop"),
      shutdownTimeoutMs: 50,
    });
    await d.shutdown("test");
    await d.closed;
    expect(order).toEqual(["stopping, socket true", "onShutdown", "onForceStop"]);
    expect(existsSync(hostPidPath())).toBe(false);
    expect(readFileSync(hostLogPath(), "utf8")).toContain("shutdown: stopping managers failed: not done after 50 ms; killed what was left; saving state anyway");
  });

  test("a stopping host says so before anything else, and how; the next host removes the marker", async () => {
    const marker = join(ctx.app, "host", "leaving");
    for (const handoff of [true, false]) {
      let seen = "";
      const d = await runDaemon({ onStopping: () => void (seen = readFileSync(marker, "utf8")), onHandoff: () => {}, onShutdown: () => {} });
      expect(existsSync(marker)).toBe(false); // the previous round's is gone
      await d.shutdown("test", { handoff });
      expect(seen).toBe(`${process.pid} ${handoff ? "handoff" : "stop"}\n`);
      expect(existsSync(marker)).toBe(true); // still there for a process that looks after the exit
    }
  });

  test("from source, starting the host needs the dev opt-in", () => {
    delete process.env.CLAUDE_MANAGER_DEV_POLICY;
    expect(() => hostSpawnArgv()).toThrow(HOST_SOURCE_ERROR);
    process.env.CLAUDE_MANAGER_DEV_POLICY = "1";
    expect(hostSpawnArgv().slice(-3)).toEqual([join(REPO, "src", "cli.ts"), "host", "serve"]);
  });
});

describe("host state", () => {
  test("missing file reads empty; debounced save is atomic, 0600, version 1; a broken file throws", async () => {
    expect(loadState()).toEqual(emptyState());
    const state = { ...emptyState(), pins: { k: "s1" } };
    saveStateDebounced(state, 20);
    expect(existsSync(hostStatePath())).toBe(false);
    await Bun.sleep(80);
    expectMode(hostStatePath(), 0o600);
    expect(loadState()).toEqual(state);
    saveStateDebounced({ ...state, pins: {} }, 10_000);
    flushState();
    expect(loadState().pins).toEqual({});
    writeFileSync(hostStatePath(), "{broken");
    expect(() => loadState()).toThrow("invalid host state JSON");
    writeFileSync(hostStatePath(), JSON.stringify({ version: 2, managers: [], pins: {} }));
    expect(() => loadState()).toThrow("unsupported host state version");
  });

  test("a debounced save lands in the home it was scheduled in, not the one current when it fires", async () => {
    ensureHostDir();
    const first = hostStatePath();
    const state = { ...emptyState(), pins: { k: "s1" } };
    saveStateDebounced(state, 20);
    const other = join(ctx.home, "other-home");
    process.env.CLAUDE_MANAGER_HOME = other; // what the next test's temp home does to the module-level timer
    writeFileSync(join(ensureHostDir(), "state.json"), JSON.stringify({ version: 1, managers: [{ id: "m1", cwd: "/x" }], pins: {} }));
    await Bun.sleep(80);
    expect(loadState().managers.map((m) => m.id)).toEqual(["m1"]);
    expect(loadState(first)).toEqual(state);
  });

  test("the boot read moves a corrupt file aside (0600) and starts from the rebuild", () => {
    ensureHostDir();
    writeFileSync(hostStatePath(), "{broken");
    const rebuilt = [{ id: "r1" }] as ManagerRecord[];
    const { state, corrupt } = loadStateOrRecover(() => rebuilt, hostStatePath(), new Date("2026-11-28T10:00:00.000Z"));
    expect(state).toEqual({ version: 1, managers: rebuilt, pins: {} });
    expect(corrupt).toBe("state.json.corrupt-2026-11-28T10-00-00-000Z");
    expect(existsSync(hostStatePath())).toBe(false);
    expectMode(join(hostStatePath(), "..", corrupt!), 0o600);
    expect(loadStateOrRecover(() => [])).toEqual({ state: emptyState(), corrupt: null }); // missing and no chat known: a first start
  });
});

describe("host command", () => {
  test("is registered, formats uptime, and rejects a bad subcommand", async () => {
    expect(commands.map((c) => c.name)).toContain("host");
    expect([formatUptime(9_000), formatUptime(62_000), formatUptime(3 * 3_600_000 + 4 * 60_000)]).toEqual(["9s", "1m 2s", "3h 4m"]);
    await expect(hostCommand.run(["nap"])).rejects.toThrow('unknown host subcommand "nap"');
  });

  test("real CLI: start spawns a detached host, a second start reports its pid, stop ends the process", async () => {
    const env = { ...process.env, CLAUDE_MANAGER_HOME: ctx.app, CLAUDE_MANAGER_DEV_POLICY: "1" };
    const cli = async (...args: string[]) => {
      const p = Bun.spawn([process.execPath, join(REPO, "src", "cli.ts"), "host", ...args], { cwd: REPO, env, stdout: "pipe", stderr: "pipe" });
      const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      return { out: out.trim(), err: err.trim(), code };
    };
    const first = await cli("start");
    expect(first.err).toBe("");
    const pid = Number(/^host started \(pid (\d+)\)$/.exec(first.out)?.[1]);
    spawned.push(pid);
    expect(pid).not.toBe(process.pid);
    expect(alive(pid)).toBe(true);
    expect(await cli("start")).toMatchObject({ out: `host already running (pid ${pid})`, code: 0 });
    expect(JSON.parse((await cli("status", "--json")).out)).toMatchObject({ running: true, pid, managers: 0 });
    expect((await cli("stop")).out).toBe(`host stopped (pid ${pid}); managers suspended`);
    const end = Date.now() + 5000;
    while (alive(pid) && Date.now() < end) await Bun.sleep(50);
    expect(alive(pid)).toBe(false);
    expect((await cli("status")).out).toBe("host not running");
  }, 30_000);
});
