import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hostCommand, stopDeps } from "../src/commands/host.command.ts";
import { MIN_CLAUDE } from "../src/host/health.context.ts";
import { HostDownError, hostCall, pingHost } from "../src/host/host.client.ts";
import { runDaemon, startManagerHost, type DaemonHandle } from "../src/host/host.daemon.ts";
import { HOST_START_TIMEOUT_MS, hostSpawnArgv } from "../src/host/host.ensure.ts";
import type { BootReport } from "../src/host/host.handoff.types.ts";
import { clearRestarting, markRestarting, restartingNow, RESTARTING_STALE_MS, runHandoffHooks, takeHandoffSummary, writeHandoffSummary } from "../src/host/host.restart.files.ts";
import { BOOT_REPORT_WAIT_MS, buildReport, HANDOFF_EXIT_WAIT_MS, restartHostReport, workLost, restartLine, stopLeftChildren, type RestartHostDeps } from "../src/host/host.restart.ts";
import { childPaths, processStartMs } from "../src/host/chat.stdio.ts";
import { mcpConfigPath } from "../src/host/manager.spawn.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import type { ManagerRecord, PingResult } from "../src/host/host.types.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

// Lossless restart, daemon/CLI side: the handoff shutdown, the report and status line, the gap retry, the old-host path,
// and one real `host serve` whose handoff exit leaves its chat child running with no signal.

const unix = posixOnly("process groups, signals and a `sh` stand-in for claude");
const daemons: DaemonHandle[] = [];
const spawned: number[] = [];
afterEach(async () => {
  for (const d of daemons.splice(0)) await d.shutdown("test");
});
// Each test stops what it spawned before the next one (the temp HOME's leak guard runs then).
afterEach(() => {
  for (const pid of spawned.splice(0)) for (const target of [-pid, pid]) {
    try {
      process.kill(target, "SIGKILL");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
    }
  }
});
const home = useTempHome();
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0), true;
  } catch {
    return false; // ESRCH: gone
  }
};
const BOOT: BootReport = { reattached: 5, resumed: 1, replayMs: 3, lost: 0 }; // test-only

/** test-only: fakes for restartHostReport, with a clock that moves 100 ms per read. */
function fakes(o: { old: Partial<PingResult>; next: Partial<PingResult>[]; managers: Partial<ManagerRecord>[]; summary?: { handedOff: string[]; cut: string[] } }) {
  let t = 1000;
  const calls: { verb: string; args: unknown }[] = [];
  const seen: { waitMs?: number; markerDuringEnd?: boolean } = {};
  const pings = [o.old, ...o.next];
  const d: RestartHostDeps = {
    ping: async () => (pings.length > 1 ? pings.shift() : pings[0]) as PingResult,
    call: (async (req: { verb: string; args: unknown }) => (calls.push(req), req.verb === "list" ? { managers: o.managers } : { stopping: true })) as never,
    end: async (_pid, _stopping, waitMs) => {
      seen.waitMs = waitMs;
      seen.markerDuringEnd = restartingNow();
      if (o.summary) writeHandoffSummary({ ...o.summary, ms: 300 }); // what the old host writes before it exits
    },
    start: async () => ({ pid: 11 }),
    silentPid: () => null,
    now: () => (t += 100),
    sleep: async () => {},
  };
  return { d, calls, seen };
}

describe("restartHostReport", () => {
  test("a handoff host: asked to hand off, waited on past its handoff deadline, report from its summary and the new boot", async () => {
    const { d, calls, seen } = fakes({
      old: { pid: 10, handoff: 1 }, next: [{ pid: 11 }, { pid: 11, boot: BOOT }],
      managers: Array.from({ length: 6 }, (_, i) => ({ id: `m${i}`, pid: 100 + i })), summary: { handedOff: ["m0", "m1", "m2", "m3", "m4", "m5"], cut: [] },
    });
    const r = await restartHostReport(d);
    expect(calls).toEqual([{ verb: "list", args: {} }, { verb: "shutdown", args: { handoff: true } }]);
    expect(seen).toEqual({ waitMs: HANDOFF_EXIT_WAIT_MS, markerDuringEnd: true });
    expect(r).toEqual({ pid: 11, report: { ms: 100, reattached: 5, resumed: 1, cut: 0, workLost: 0 } });
    expect(restartLine(r!.report)).toBe("Restarted in 0.1 s · 5 kept running · 1 resumed · work lost 0");
    expect(restartingNow()).toBe(false); // the marker is gone once the new host answers
    expect(takeHandoffSummary()).toBeNull(); // read once
  });

  test("an old host without `handoff`: the old stop path, every running chat counted as a one-time cut", async () => {
    const { d, calls } = fakes({ old: { pid: 10 }, next: [{ pid: 11, boot: { ...BOOT, reattached: 0, resumed: 2 } }], managers: [{ id: "a", pid: 1 }, { id: "b", pid: 2 }, { id: "c", pid: null }] });
    const r = await restartHostReport(d);
    expect(calls.at(-1)).toEqual({ verb: "shutdown", args: {} });
    expect(r!.report).toMatchObject({ reattached: 0, resumed: 2, cut: 2, workLost: 2, oneTimeCut: true });
    expect(restartLine(r!.report)).toContain("(one-time cut: the old host could not hand its chats over)");
  });

  test("no host: nothing to restart", async () => {
    const { d, calls } = fakes({ old: null as never, next: [], managers: [] });
    expect(await restartHostReport({ ...d, ping: async () => null })).toBeNull();
    expect(calls).toEqual([]);
  });

  test("workLost is computed: cut + the new host's measured loss + handed-off children neither adopted nor resumed", () => {
    expect(buildReport(900, 4, { handedOff: ["a", "b", "c"], cut: ["d"] }, { reattached: 2, resumed: 0, replayMs: 1, lost: 2 }, false))
      .toEqual({ ms: 900, reattached: 2, resumed: 0, cut: 1, workLost: 1 + 2 + 1 });
    expect(buildReport(900, 4, null, undefined, false).workLost).toBe(4); // no summary: every running child counts as cut
    expect(workLost({ unechoed: 0, unpublished: 0, cut: 0 })).toBe(0);
    expect(workLost({ unechoed: 3, unpublished: 2, cut: 1 })).toBe(6); // (sent − echoed) + (written − published) + cut
  });
});

describe("the restarting marker and the gap retry", () => {
  test("a refused call retries while the marker is fresh, and lands once the new host listens; ping never waits", async () => {
    markRestarting();
    const t0 = Date.now();
    expect(await pingHost()).toBeNull();
    expect(Date.now() - t0).toBeLessThan(1000);
    setTimeout(() => void runDaemon({ handlers: { list: () => ({ managers: [] }) } }).then((d) => daemons.push(d)), 600);
    expect(await hostCall({ verb: "list", args: {} })).toEqual({ managers: [] });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(600);
    clearRestarting();
  });

  test("the retry covers a whole restart (handoff with a terminal's quiet-wait, start, boot) and gives up only once the marker goes", async () => {
    expect(RESTARTING_STALE_MS).toBeGreaterThan(HANDOFF_EXIT_WAIT_MS + HOST_START_TIMEOUT_MS + BOOT_REPORT_WAIT_MS);
    markRestarting();
    setTimeout(clearRestarting, 700); // a restart that ends without a new host: the caller stops waiting with it
    const t0 = Date.now();
    await expect(hostCall({ verb: "list", args: {} })).rejects.toBeInstanceOf(HostDownError);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(600);
  });

  test("without the marker (or with a stale one) a refused call fails at once", async () => {
    const t0 = Date.now();
    await expect(hostCall({ verb: "list", args: {} })).rejects.toBeInstanceOf(HostDownError);
    markRestarting();
    expect(restartingNow(Date.now() + RESTARTING_STALE_MS + 1)).toBe(false);
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  test("handoff hooks are awaited, a failing or slow one is logged and bounded", async () => {
    const lines: string[] = [];
    let done = false;
    await runHandoffHooks([async () => void (await Bun.sleep(20), (done = true)), async () => { throw new Error("boom"); }, () => new Promise(() => {})], (l) => lines.push(l), 100);
    expect(done).toBe(true);
    expect(lines).toEqual(["handoff: hook 1 failed: boom", "handoff: hooks not done after 100 ms; handing off anyway"]);
  });
});

describe("daemon handoff", () => {
  test("ping says handoff and boot; `shutdown {handoff}` runs onHandoff, never onShutdown or onForceStop", async () => {
    const ran: string[] = [];
    const d = await runDaemon({
      onHandoff: () => void ran.push("handoff"), onShutdown: () => void ran.push("shutdown"), onForceStop: () => void ran.push("force"), boot: () => BOOT,
    });
    expect(await pingHost()).toMatchObject({ handoff: 1, boot: BOOT });
    await hostCall({ verb: "shutdown", args: { handoff: true } });
    await d.closed;
    expect(ran).toEqual(["handoff"]);
  });

  test("a second stop request during a handoff (SIGTERM, Ctrl-C) exits at once and kills no child", async () => {
    const ran: string[] = [];
    let release!: () => void;
    const handoff = spyOn(ManagerRegistry.prototype, "handoffAll").mockImplementation(() => new Promise((r) => (ran.push("handoff"), (release = () => r({ handedOff: ["m1"], cut: [], ms: 1 })))));
    const kill = spyOn(ManagerRegistry.prototype, "killAll").mockImplementation(async () => void ran.push("killAll"));
    try {
      const d = await startManagerHost({ claudeVersion: async () => MIN_CLAUDE, agents: async () => [] });
      const done = d.shutdown("restart", { handoff: true });
      for (const end = Date.now() + 3000; !ran.includes("handoff") && Date.now() < end;) await Bun.sleep(10);
      await d.forceStop("SIGTERM while stopping");
      release();
      await done;
    } finally {
      handoff.mockRestore();
      kill.mockRestore();
    }
    expect(ran).toEqual(["handoff"]);
  });

  test("a plain shutdown still stops the children; a daemon without onHandoff does not offer it", async () => {
    const ran: string[] = [];
    const d = await runDaemon({ onShutdown: () => void ran.push("shutdown") });
    expect((await pingHost())?.handoff).toBeUndefined();
    await hostCall({ verb: "shutdown", args: { handoff: true } }); // asked anyway: falls back to the stop path
    await d.closed;
    expect(ran).toEqual(["shutdown"]);
  });
});

test("`host stop` with no host running stops the chats a restart left running", async () => {
  const saved = stopDeps.reapLeft;
  stopDeps.reapLeft = async () => ["m1", "m2"];
  const lines: string[] = [];
  const log = console.log;
  console.log = (l: string) => void lines.push(l);
  try {
    expect(await hostCommand.run(["stop", "--json"])).toBe(0);
  } finally {
    console.log = log;
    stopDeps.reapLeft = saved;
  }
  expect(JSON.parse(lines[0]!)).toEqual({ stopped: false, running: false, killed: ["m1", "m2"] });
});

unix.test("left-over children: only one proven ours (meta pid + start time + --mcp-config in argv) is stopped", async () => {
  const sleeper = (marker: string) => {
    const p = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 60000)", marker], { detached: true, stdout: "ignore", stderr: "ignore" });
    spawned.push(p.pid);
    return p.pid;
  };
  const writeMeta = async (id: string, pid: number) => {
    let startMs: number | null = null;
    for (const end = Date.now() + 3000; startMs === null && Date.now() < end; await Bun.sleep(50)) startMs = processStartMs(pid);
    mkdirSync(childPaths(id).dir, { recursive: true });
    writeFileSync(childPaths(id).meta, JSON.stringify({ pid, startMs }));
  };
  const [ours, resumed, noMeta] = ["eeeeeeee-0000-4000-8000-000000000001", "eeeeeeee-0000-4000-8000-000000000002", "eeeeeeee-0000-4000-8000-000000000003"]; // test-only
  const oursPid = sleeper(mcpConfigPath(ours));
  const resumedPid = sleeper(`--resume ${resumed}`); // the owner's own `claude --resume <id>`: the id, not our --mcp-config
  const noMetaPid = sleeper(mcpConfigPath(noMeta));
  await writeMeta(ours, oursPid);
  await writeMeta(resumed, resumedPid);
  mkdirSync(childPaths(noMeta).dir, { recursive: true }); // a dir with no meta.json
  expect(await stopLeftChildren({ graceMs: 2000 })).toEqual([ours]);
  for (const end = Date.now() + 2000; alive(oursPid) && Date.now() < end;) await Bun.sleep(25);
  expect([alive(oursPid), alive(resumedPid), alive(noMetaPid)]).toEqual([false, true, true]);
});

test("boot order: reattachAll runs after every exit hook is wired, and is settled before the socket serves", async () => {
  const order: string[] = [];
  const onExit = spyOn(ManagerRegistry.prototype, "onChildExit");
  const reattach = spyOn(ManagerRegistry.prototype, "reattachAll");
  onExit.mockImplementation(() => (order.push("exit hook"), () => {}));
  reattach.mockImplementation(async () => (await Bun.sleep(50), order.push("reattached"), BOOT));
  try {
    const d = await startManagerHost({ claudeVersion: async () => MIN_CLAUDE, agents: async () => [] });
    daemons.push(d);
    order.push("serving");
    expect((await pingHost())?.boot).toEqual(BOOT);
  } finally {
    onExit.mockRestore();
    reattach.mockRestore();
  }
  expect(order.lastIndexOf("exit hook")).toBeLessThan(order.indexOf("reattached"));
  expect(order.indexOf("reattached")).toBeLessThan(order.indexOf("serving"));
  expect(order.filter((o) => o === "exit hook").length).toBeGreaterThanOrEqual(3); // wiring, crash resumer, autopilot
});

/** test-only `claude`: answers the version and agents probes; a chat child runs fake-claude and logs every signal it gets. */
function signalLoggingClaude(): { bin: string; signals: string } {
  const dir = join(home.home, "bin");
  mkdirSync(dir, { recursive: true });
  const signals = join(dir, "signals"), wrap = join(dir, "wrap.ts"), bin = join(dir, "claude");
  writeFileSync(wrap, [
    `import { appendFileSync } from "node:fs";`,
    `for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => { appendFileSync(${JSON.stringify(signals)}, s + "\\n"); process.exit(0); });`,
    `await import(${JSON.stringify(join(import.meta.dir, "fixtures", "fake-claude.ts"))});`,
  ].join("\n"));
  writeFileSync(bin, [
    "#!/bin/sh",
    'case "$*" in',
    `  *--version*) echo "${MIN_CLAUDE} (Claude Code)"; exit 0;;`,
    "  *agents*) echo '[]'; exit 0;;",
    "  *--json-schema*) exit 1;;",
    "esac",
    `exec "${process.execPath}" "${wrap}" "$@"`,
  ].join("\n") + "\n");
  chmodSync(bin, 0o755);
  return { bin, signals };
}

/** test-only: a real `host serve` (signal-logging fake claude) running one chat that stays mid-turn. */
async function realHostWithChat() {
  const { bin, signals } = signalLoggingClaude();
  const cwd = join(home.home, "proj");
  mkdirSync(cwd, { recursive: true });
  // A chat that answers init, then stays mid-turn for a minute (as host.stop.test's busy fixture).
  const fixture = join(home.home, "busy.jsonl");
  const lines = readFileSync(join(import.meta.dir, "fixtures", "stream-json", "multi-turn.jsonl"), "utf8").split("\n").slice(0, 4);
  writeFileSync(fixture, [...lines, JSON.stringify({ __cue: "sleep", ms: 60_000 })].join("\n") + "\n");
  const env = { ...process.env, CLAUDE_MANAGER_CLAUDE_BIN: bin, FAKE_CLAUDE_FIXTURE: fixture };
  const serve = () => {
    const p = Bun.spawn(hostSpawnArgv(), { cwd: home.home, env, detached: true, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    spawned.push(p.pid);
    return p;
  };
  const host = serve();
  let live: PingResult | null = null;
  for (const end = Date.now() + 15_000; !live && Date.now() < end; await Bun.sleep(100)) live = await pingHost();
  expect(live?.handoff).toBe(1);
  const rec = await hostCall<ManagerRecord>({ verb: "start", args: { cwd: realpathSync(cwd), prompt: "hello" } });
  let child: number | null = null;
  for (const end = Date.now() + 10_000; child === null && Date.now() < end; await Bun.sleep(100)) {
    child = (await hostCall<{ managers: ManagerRecord[] }>({ verb: "list", args: {} })).managers.find((m) => m.id === rec.id)?.pid ?? null;
  }
  expect(child).not.toBeNull();
  spawned.push(child!);
  await Bun.sleep(300);
  expect(alive(child!)).toBe(true); // mid-turn when the restart comes
  return { host, rec, child: child!, signals, serve };
}

unix.test("a real `host serve`: a handoff exit leaves the chat child running and sends it no signal", async () => {
  const { host, rec, child, signals } = await realHostWithChat();
  await hostCall({ verb: "shutdown", args: { handoff: true } });
  expect(await Promise.race([host.exited, Bun.sleep(HANDOFF_EXIT_WAIT_MS).then(() => "timeout")])).toBe(0);
  await Bun.sleep(300); // a signal sent at exit would have landed by now
  expect(alive(child)).toBe(true);
  expect(existsSync(signals) ? readFileSync(signals, "utf8") : "").toBe("");
  expect(existsSync(childPaths(rec.id).handoff)).toBe(true); // handed off, not merely left behind
}, 120_000);

unix.test("an MCP tool call made in the restart gap (no host listening) waits it out and is answered by the new host", async () => {
  const { host, rec, child, serve } = await realHostWithChat();
  markRestarting(); // what `host restart` does before asking for the handoff
  await hostCall({ verb: "shutdown", args: { handoff: true } });
  expect(await Promise.race([host.exited, Bun.sleep(HANDOFF_EXIT_WAIT_MS).then(() => "timeout")])).toBe(0);
  expect(await pingHost()).toBeNull(); // the gap: nothing listens
  // The path an `mcp serve` child takes for every tool (mcp.command.ts): a plain hostCall.
  const call = hostCall<{ manager: ManagerRecord }>({ verb: "status", args: { managerId: rec.id } });
  await Bun.sleep(500);
  const next = serve();
  try {
    const answer = await call;
    expect(answer.manager.id).toBe(rec.id);
    expect(answer.manager.pid).toBe(child); // the new host adopted the same child
    expect(alive(child)).toBe(true);
  } finally {
    clearRestarting();
    await hostCall({ verb: "shutdown", args: {} }); // a plain stop: the new host stops its adopted child
    await Promise.race([next.exited, Bun.sleep(30_000)]);
  }
}, 120_000);
