import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Checkpointer } from "../src/brain/brain.checkpoint.ts";
import { CANCELLED_CAUSE, defaultRun } from "../src/claude/claude.oneshot.ts";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { MIN_CLAUDE } from "../src/host/health.context.ts";
import { hostCall, pingHost } from "../src/host/host.client.ts";
import { runDaemon, SHUTDOWN_STOP_TIMEOUT_MS, startManagerHost, type DaemonHandle } from "../src/host/host.daemon.ts";
import { STOP_SIGINT_AFTER_MS } from "../src/host/chat.timeouts.ts";
import { hostCommand, stopDeps, stopWait } from "../src/commands/host.command.ts";
import { runUninstall } from "../src/commands/uninstall.command.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { isHostProcess, markLeaving } from "../src/host/host.ensure.ts";
import { endHost, HOST_TERM_GRACE_MS } from "../src/host/host.restart.ts";
import { ensureHostDir, hostEnsureLockPath, hostLogPath, hostPidPath, hostStoppedPath } from "../src/host/host.paths.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { loadState } from "../src/host/host.state.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { withFileLock } from "../src/storage/file.lock.ts";
import { brainFixture, disposers, KEY, message, turnEnd } from "./host.brain.fixture.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

// Host stop: a deadline, nothing new started while stopping, a second stop request exits at once, one host per state dir.

const REPO = join(import.meta.dir, "..");
const FAKE = join(import.meta.dir, "fixtures", "fake-claude.ts");
const unix = posixOnly("process groups, signals and a `sh` stand-in for claude");
/** Hosts, busy children and one-shots this file started: each leads its own process group. */
const spawned: number[] = [];
/** A stop that waited for anything (a child's 10 s SIGINT wait, a 60 s one-shot) takes longer than this. */
const PROMPT_MS = STOP_SIGINT_AFTER_MS;
let daemon: DaemonHandle | undefined;
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false; // ESRCH: gone
  }
};
const gone = async (pid: number, ms: number) => {
  for (const end = Date.now() + ms; alive(pid) && Date.now() < end;) await Bun.sleep(25);
  return !alive(pid);
};
// Before useTempHome: afterEach hooks run in registration order, so these run while this test's HOME exists.
afterEach(async () => {
  await daemon?.shutdown("test");
  daemon = undefined;
  for (const d of disposers.splice(0).reverse()) await d();
});
afterAll(() => {
  for (const pid of spawned) {
    for (const target of [-pid, pid]) {
      try {
        process.kill(target, "SIGKILL");
      } catch {
        continue; // ESRCH: that group or process is already gone
      }
    }
  }
});
const home = useTempHome();
const { rec, setup, projectTranscript } = brainFixture(home);

/**
 * test-only stand-in for `claude` (one path, as CLAUDE_MANAGER_CLAUDE_BIN needs): a one-shot (`--json-schema`) records
 * "<pid> <parent pid>" and sleeps like a slow model call; a chat child is the fake CLI that ignores SIGINT and SIGTERM,
 * like a real claude busy mid-turn, so only SIGKILL ends it.
 */
function fakeClaudeBin(): { bin: string; oneshots: () => { pid: number; ppid: number }[] } {
  const dir = join(home.home, "bin");
  mkdirSync(dir, { recursive: true });
  const log = join(dir, "oneshots");
  const bin = join(dir, "claude");
  writeFileSync(bin, [
    "#!/bin/sh",
    'case "$*" in',
    `  *--version*) echo "${MIN_CLAUDE} (Claude Code)"; exit 0;;`,
    `  *--json-schema*) echo "$$ $PPID" >> "${log}"; exec sleep 60;;`,
    "  *agents*) echo '[]'; exit 0;;",
    "esac",
    "trap '' INT TERM",
    `exec "${process.execPath}" "${FAKE}" "$@"`,
  ].join("\n") + "\n");
  chmodSync(bin, 0o755);
  const oneshots = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => {
    const [pid, ppid] = l.split(" ").map(Number);
    if (!spawned.includes(pid!)) spawned.push(pid!);
    return { pid: pid!, ppid: ppid! };
  }) : []);
  return { bin, oneshots };
}

/** A chat fixture that answers init, then stays mid-turn for a minute. */
function busyFixture(): string {
  const path = join(home.home, "busy.jsonl");
  const lines = readFileSync(join(import.meta.dir, "fixtures", "stream-json", "multi-turn.jsonl"), "utf8").split("\n").slice(0, 4);
  writeFileSync(path, [...lines, JSON.stringify({ __cue: "sleep", ms: 60_000 })].join("\n") + "\n");
  return path;
}

/** One SessionEnd hook line for a fresh session, as a stopping child's hook writes it; the host drains it into a checkpoint. */
function queueSessionEnd(): void {
  const session = crypto.randomUUID();
  const line = { ts: new Date().toISOString(), session, transcript_path: projectTranscript(session), trigger: "session-end", key: "proj-key" };
  mkdirSync(join(home.app, "brain"), { recursive: true });
  appendFileSync(join(home.app, "brain", "queue.jsonl"), JSON.stringify(line) + "\n");
}

const project = () => {
  const dir = join(home.home, "proj");
  mkdirSync(dir, { recursive: true });
  return realpathSync(dir);
};

describe("one-shot cancel", () => {
  unix.test("an abort kills the running one-shot's process group; an aborted signal starts nothing", async () => {
    const pidFile = join(home.home, "oneshot.pid");
    const ac = new AbortController();
    const run = defaultRun(["sh", "-c", `echo $$ > "${pidFile}"; exec sleep 30`], { cwd: home.home, env: { PATH: process.env.PATH ?? "" }, stdin: "", timeoutMs: 60_000, signal: ac.signal });
    for (const end = Date.now() + 5000; !existsSync(pidFile) && Date.now() < end;) await Bun.sleep(10);
    const pid = Number(readFileSync(pidFile, "utf8"));
    expect(alive(pid)).toBe(true);
    ac.abort();
    await expect(run).rejects.toThrow(CANCELLED_CAUSE);
    expect(await gone(pid, 2000)).toBe(true);
    // Pre-aborted: no spawn at all (this binary does not exist, so a spawn would fail differently).
    await expect(defaultRun(["/nonexistent/claude"], { cwd: home.home, env: {}, stdin: "", timeoutMs: 1000, signal: ac.signal })).rejects.toThrow(CANCELLED_CAUSE);
  });

  test("Checkpointer.close: the running model call is aborted, queued and later requests never run, no retry or failure is kept", async () => {
    const signals: AbortSignal[] = [];
    const logs: string[] = [];
    const ck = new Checkpointer({
      summarize: (a) => new Promise((_, reject) => {
        signals.push(a.signal!);
        a.signal!.addEventListener("abort", () => reject(new Error("killed")));
      }),
      readDelta: () => ({ text: "user: hi\nassistant: ok", nextOffset: 10, changed: true, lastAssistantText: "ok" }),
      parseBrainUpdate: () => null,
      model: "haiku",
      claudeBin: "/bin/false",
      log: (_l, m) => logs.push(m),
    });
    expect(ck.enqueue({ key: KEY, session: "s1", transcriptPath: "/t1", trigger: "session_end" }).queued).toBe(true);
    expect(ck.enqueue({ key: KEY, session: "s2", transcriptPath: "/t2", trigger: "session_end" }).queued).toBe(true);
    for (const end = Date.now() + 2000; !signals.length && Date.now() < end;) await Bun.sleep(5);
    ck.close();
    await ck.whenIdle(KEY);
    expect(signals).toHaveLength(1); // s2 never ran
    expect(signals[0]!.aborted).toBe(true);
    expect(ck.enqueue({ key: KEY, session: "s3", transcriptPath: "/t3", trigger: "manual" })).toEqual({ queued: false, reason: "closing" });
    expect(ck.status(KEY).failure).toBeUndefined();
    expect(logs.join("\n")).toContain("dropped, the host is stopping");
  });

  test("HostBrain.beginClose: turn ends, exits and the hook queue start no checkpoint; queued lines stay for the next host", async () => {
    const { brain, recs, calls, idle } = setup();
    const m = rec();
    recs.push(m);
    brain.beginClose();
    brain.onEvent(message(m.id, "Edit"));
    brain.onEvent(turnEnd(m.id, 95));
    brain.onExit(m);
    writeFileSync(join(home.home, "queue.jsonl"), "{}\n");
    expect(brain.drain()).toBe(0);
    await idle();
    expect(calls.summarize).toBe(0);
    expect(existsSync(join(home.home, "queue.jsonl"))).toBe(true);
  });
});

describe("host stop deadline (in process)", () => {
  unix.test("N busy managers that ignore SIGINT/SIGTERM: stop ends at the deadline and every child's group is killed", async () => {
    const { bin } = fakeClaudeBin();
    process.env.FAKE_CLAUDE_FIXTURE = busyFixture();
    const N = 6;
    const DEADLINE_MS = 1500;
    daemon = await startManagerHost({
      settings: { ...MANAGERS_DEFAULTS, approvalTimeoutMin: 0, hostMaxManagers: N },
      claudeVersion: async () => MIN_CLAUDE,
      registry: { claudeBin: [bin], timeouts: { sigintAfterMs: 60_000 } },
      brain: { summarize: async () => { throw new Error("test-only: no model run expected"); } },
      shutdownTimeoutMs: DEADLINE_MS,
    });
    const cwd = project();
    const pids: number[] = [];
    for (let i = 0; i < N; i++) {
      const m = await hostCall<ManagerRecord>({ verb: "start", args: { cwd, separate: true, prompt: "work" } });
      pids.push(m.pid!);
      spawned.push(m.pid!);
    }
    expect(pids.every((p) => typeof p === "number" && alive(p))).toBe(true);
    const d = daemon;
    daemon = undefined;
    const t0 = Date.now();
    await d.shutdown("test");
    await d.closed;
    // 60 s of SIGINT wait per child would pass the deadline: the deadline kills them, and their exits are recorded.
    expect(Date.now() - t0).toBeLessThan(DEADLINE_MS + PROMPT_MS);
    for (const p of pids) expect(await gone(p, 3000)).toBe(true);
    expect(loadState().managers.map((m) => [m.status, m.pid])).toEqual(pids.map(() => ["suspended", null]));
    expect(existsSync(hostPidPath())).toBe(false);
  }, 30_000);
});

describe("end a host by pid", () => {
  test("SIGTERM, then SIGKILL after the grace; one that exits on the SIGTERM gets nothing more, one already gone nothing at all", async () => {
    const sent: string[] = [];
    let living = true;
    const deps = { alive: () => living, isHost: () => true, signal: (_p: number, s: NodeJS.Signals) => void sent.push(s), graceMs: 50, killWaitMs: 50 };
    await expect(endHost(4242, deps)).rejects.toThrow("host pid 4242 is still stopping");
    expect(sent).toEqual(["SIGTERM", "SIGKILL"]);
    sent.length = 0;
    await endHost(4242, { ...deps, signal: (_p, s) => (sent.push(s), void (living = s !== "SIGTERM")) });
    expect(sent).toEqual(["SIGTERM"]);
    sent.length = 0;
    await endHost(4242, deps); // living is false now
    expect(sent).toEqual([]);
  });

  test("SIGKILL comes only after a grace past the host's own shutdown deadline", async () => {
    const sent: { sig: string; at: number }[] = [];
    const t0 = Date.now();
    let living = true;
    await endHost(4242, { alive: () => living, isHost: () => true, signal: (_p, sig) => void (sent.push({ sig, at: Date.now() - t0 }), sig === "SIGKILL" && (living = false)), graceMs: 300, killWaitMs: 50 });
    expect(sent.map((x) => x.sig)).toEqual(["SIGTERM", "SIGKILL"]);
    expect(sent[1]!.at).toBeGreaterThanOrEqual(300);
    expect(HOST_TERM_GRACE_MS).toBeGreaterThan(SHUTDOWN_STOP_TIMEOUT_MS);
  });

  test("a host that already said it is leaving is only waited for, past the grace; SIGKILL once its deadline is over", async () => {
    ensureHostDir();
    markLeaving(false); // names this process
    const sent: string[] = [];
    const t0 = Date.now();
    const deps = { isHost: () => true, signal: (_p: number, s: NodeJS.Signals) => void sent.push(s), graceMs: 50, killWaitMs: 50 };
    await endHost(process.pid, { ...deps, alive: () => Date.now() - t0 < 500 });
    expect(sent).toEqual([]);
    await expect(endHost(process.pid, { ...deps, alive: () => true, leaveMs: 200 })).rejects.toThrow("is still stopping");
    expect(sent).toEqual(["SIGKILL"]);
  });

  test("a pid that is no longer the host is never signalled", async () => {
    const sent: string[] = [];
    await endHost(4242, { alive: () => true, isHost: () => false, signal: (_p, s) => void sent.push(s), graceMs: 50, killWaitMs: 50 });
    expect(sent).toEqual([]);
  });

  test("`host stop` with a pid file that names another program, a dead pid or nothing: no host running, no signal", async () => {
    ensureHostDir();
    const other = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 30000)"], { stdout: "ignore", stderr: "ignore" });
    const dead = Bun.spawn([process.execPath, "-e", ""], { stdout: "ignore", stderr: "ignore" });
    await dead.exited;
    const lines: string[] = [];
    const log = spyOn(console, "log").mockImplementation((l: string) => void lines.push(l));
    try {
      for (const pid of [other.pid, dead.pid, null]) {
        if (pid === null) rmSync(hostPidPath(), { force: true });
        else writeFileSync(hostPidPath(), `${pid}\n`);
        expect(await hostCommand.run(["stop"])).toBe(0);
      }
      expect(lines).toEqual(["host not running", "host not running", "host not running"]);
      expect([other.exitCode, other.signalCode, alive(other.pid)]).toEqual([null, null, true]);
    } finally {
      log.mockRestore();
      other.kill("SIGKILL");
    }
  });

  test("`host stop` while a host is being replaced (no pid file yet): it waits, asks the new host, and takes no chat for a left-over", async () => {
    ensureHostDir();
    const lines: string[] = [];
    let reaped = 0;
    const log = spyOn(console, "log").mockImplementation((l: string) => void lines.push(l));
    const saved = { reapLeft: stopDeps.reapLeft, isAlive: stopWait.isAlive };
    stopDeps.reapLeft = async () => (reaped++, ["m1"]);
    stopWait.isAlive = () => existsSync(hostPidPath()); // the daemon runs in this process
    let d: Awaited<ReturnType<typeof runDaemon>> | undefined;
    let stop: Promise<number> | undefined;
    try {
      await withFileLock(hostEnsureLockPath(), async () => {
        stop = Promise.resolve(hostCommand.run(["stop"]));
        await Bun.sleep(500);
        expect([lines, reaped]).toEqual([[], 0]);
        d = await runDaemon();
      });
      expect(await stop).toBe(0);
      await d!.closed;
      expect([lines, reaped]).toEqual([[`host stopped (pid ${process.pid}); managers suspended`], 0]);
      lines.length = 0;
      expect(await hostCommand.run(["stop", "--json"])).toBe(0); // nothing runs now: left-over chats are reaped
      expect(lines.map((l) => JSON.parse(l))).toEqual([{ stopped: false, running: false, killed: ["m1"] }]);
      expect(existsSync(hostEnsureLockPath())).toBe(false);
    } finally {
      log.mockRestore();
      stopDeps.reapLeft = saved.reapLeft;
      stopWait.isAlive = saved.isAlive;
      await d?.shutdown("test");
    }
  });
});

unix.describe("real host process", () => {
  const cli = async (env: Record<string, string | undefined>, ...args: string[]) => {
    const p = Bun.spawn([process.execPath, join(REPO, "src", "cli.ts"), "host", ...args], { cwd: REPO, env, stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { out: out.trim(), err: err.trim(), code };
  };
  const hostEnv = (bin: string) => ({ ...process.env, CLAUDE_MANAGER_DEV_POLICY: "1", CLAUDE_MANAGER_CLAUDE_BIN: bin, FAKE_CLAUDE_FIXTURE: busyFixture() });
  const startHost = async (env: Record<string, string | undefined>) => {
    const r = await cli(env, "start");
    const pid = Number(/host started \(pid (\d+)\)/.exec(r.out)?.[1]);
    expect(r.err).toBe("");
    expect(pid).toBeGreaterThan(0);
    spawned.push(pid);
    return pid;
  };
  /**
   * A chat manager whose child ignores SIGINT/SIGTERM. A stop sends SIGINT at once (a FIFO stdin never ends), so it must
   * wait for the child's first event: before it, `sh` may not have run its `trap` yet, and the SIGINT would end it.
   */
  const startBusyManager = async () => {
    const m = await hostCall<ManagerRecord>({ verb: "start", args: { cwd: project(), prompt: "work" } });
    spawned.push(m.pid!);
    const seen = () => hostCall<{ managers: ManagerRecord[] }>({ verb: "list", args: {} }).then((l) => l.managers.find((x) => x.id === m.id)?.lastEventAt ?? null);
    for (const end = Date.now() + 10_000; !(await seen()) && Date.now() < end;) await Bun.sleep(25);
    expect(await seen()).not.toBeNull();
    return m;
  };

  test("restart with a checkpoint model run in flight: it is killed, the old host exits, one host runs, no one-shot after the stop began", async () => {
    const { bin, oneshots } = fakeClaudeBin();
    const env = hostEnv(bin);
    queueSessionEnd(); // drained at boot: a one-shot starts at once
    const old = await startHost(env);
    for (const end = Date.now() + 10_000; !oneshots().length && Date.now() < end;) await Bun.sleep(50);
    expect(oneshots()).toEqual([{ pid: expect.any(Number), ppid: old }]);
    queueSessionEnd(); // a line a stopping child's SessionEnd hook writes: must not be checkpointed by the stopping host
    const t0 = Date.now();
    const r = await cli(env, "restart");
    expect(r).toMatchObject({ code: 0, err: "" });
    // The restart status line (owner order 2026-12-14): a line this misses would leave the new host running unseen.
    const fresh = Number(/^Restarted in \d+\.\d s · .* \(pid (\d+)\)$/m.exec(r.out)?.[1]);
    expect(fresh).toBeGreaterThan(0);
    spawned.push(fresh);
    expect(Date.now() - t0).toBeLessThan(PROMPT_MS); // the 60 s one-shot was killed, not waited for
    expect(await gone(old, 2000)).toBe(true);
    expect(await gone(oneshots()[0]!.pid, 3000)).toBe(true);
    expect(alive(fresh)).toBe(true);
    expect((await pingHost())?.pid).toBe(fresh);
    expect(oneshots().filter((o) => o.ppid === old)).toHaveLength(1); // the stopping host started no other
    expect(await cli(env, "stop")).toMatchObject({ code: 0 });
    expect(await gone(fresh, 5000)).toBe(true);
  }, 40_000);

  test("SIGTERM stops the host; a SIGTERM while it is stopping exits at once and kills busy children", async () => {
    const { bin } = fakeClaudeBin();
    const env = hostEnv(bin);
    const first = await startHost(env);
    process.kill(first, "SIGTERM");
    expect(await gone(first, 5000)).toBe(true);

    const pid = await startHost(env);
    const m = await startBusyManager();
    expect(alive(m.pid!)).toBe(true);
    await hostCall({ verb: "shutdown", args: {} }); // the child ignores SIGINT/SIGTERM: this stop would take 18 s
    await Bun.sleep(300);
    expect(alive(pid)).toBe(true);
    const t0 = Date.now();
    process.kill(pid, "SIGTERM");
    expect(await gone(pid, PROMPT_MS)).toBe(true);
    expect(Date.now() - t0).toBeLessThan(PROMPT_MS); // the graceful stop of this child would take 18 s
    expect(await gone(m.pid!, 2000)).toBe(true);
    expect(readFileSync(join(home.app, "host", "host.log"), "utf8")).toContain("stopping now: SIGTERM while stopping");
  }, 30_000);

  const SILENT_NOTE = "The host does not answer. Stopping it; this can take about 40 seconds.";
  const hostLogText = () => readFileSync(hostLogPath(), "utf8");
  /** Silent as a stuck host is: a stopped process answers nothing and takes no signal but SIGKILL until SIGCONT. */
  const freeze = (pid: number) => process.kill(pid, "SIGSTOP");

  test("`host stop` on a frozen host: SIGKILL after its grace, the chat it leaves is stopped too, and it says stopped", async () => {
    const { bin } = fakeClaudeBin();
    const env = hostEnv(bin);
    const pid = await startHost(env);
    const m = await startBusyManager();
    freeze(pid);
    const t0 = Date.now();
    const p = Bun.spawn([process.execPath, join(REPO, "src", "cli.ts"), "host", "stop"], { cwd: REPO, env, stdout: "pipe", stderr: "pipe" });
    const err = p.stderr.getReader();
    expect(new TextDecoder().decode((await err.read()).value)).toBe(`${SILENT_NOTE}\n`);
    expect([alive(pid), Date.now() - t0 < HOST_TERM_GRACE_MS]).toEqual([true, true]); // said at the start, not at the end
    expect([await new Response(p.stdout).text(), await p.exited, (await err.read()).done]).toEqual([`host stopped (pid ${pid}); managers suspended\n`, 0, true]);
    expect(Date.now() - t0).toBeGreaterThan(HOST_TERM_GRACE_MS);
    expect([await gone(pid, 2000), await gone(m.pid!, 2000)]).toEqual([true, true]);
    expect(hostLogText()).toContain(`host pid ${pid} does not answer and still runs; sending SIGKILL`);
    expect(existsSync(hostStoppedPath())).toBe(true); // the dashboard leaves it down
  }, 70_000);

  test("`host stop` twice on a silent host that wakes: one SIGTERM, a graceful stop, no error, no SIGKILL", async () => {
    const { bin } = fakeClaudeBin();
    const env = hostEnv(bin);
    const pid = await startHost(env);
    freeze(pid);
    const stops = [cli(env, "stop"), cli(env, "stop")];
    for (const end = Date.now() + 30_000; !hostLogText().includes("sending SIGTERM") && Date.now() < end;) await Bun.sleep(50);
    await Bun.sleep(1000); // the second is waiting by now
    process.kill(pid, "SIGCONT");
    const done = await Promise.all(stops);
    expect(done.map((r) => r.code)).toEqual([0, 0]);
    expect(done.map((r) => r.err).sort()).toEqual(["", SILENT_NOTE]); // only the one that ends it says so
    expect(done.map((r) => r.out).sort()).toEqual(["host not running", `host stopped (pid ${pid}); managers suspended`]);
    expect(await gone(pid, 2000)).toBe(true);
    expect(hostLogText().match(/sending SIG\w+/g)).toEqual(["sending SIGTERM"]);
    expect(hostLogText()).toContain("stopping: SIGTERM");
    expect(hostLogText()).not.toContain("stopping now");
  }, 70_000);

  test("`host stop` on a host only slow to answer: asked as usual, no signal", async () => {
    const { bin } = fakeClaudeBin();
    const env = hostEnv(bin);
    const pid = await startHost(env);
    freeze(pid);
    const stop = cli(env, "stop");
    for (const end = Date.now() + 30_000; !existsSync(hostEnsureLockPath()) && Date.now() < end;) await Bun.sleep(25); // the first ping went unanswered
    process.kill(pid, "SIGCONT");
    expect(await stop).toEqual({ code: 0, err: "", out: `host stopped (pid ${pid}); managers suspended` });
    expect(hostLogText()).toContain("stopping: stop requested");
    expect(hostLogText()).not.toContain("sending SIG");
  }, 60_000);

  test("`uninstall --purge-data` with a silent host: the host is gone before the files are", async () => {
    const { bin } = fakeClaudeBin();
    const pid = await startHost(hostEnv(bin));
    await install(resolveTarget("user"), await loadConfig());
    freeze(pid);    const lines: string[] = [];
    const log = spyOn(console, "log").mockImplementation((l: string) => {
      lines.push(l);
      // Not alive(pid): macOS keeps a killed process' pid for some ms while it exits (ps: state E), though none of its code runs any more.
      if (l.startsWith("Stopped the host")) expect([isHostProcess(pid), existsSync(home.app)]).toEqual([false, true]);
    });
    try {
      expect(await runUninstall(["--purge-data"], { env: {} })).toBe(0);
    } finally {
      log.mockRestore();
    }
    expect(lines).toContain(`Stopped the host (pid ${pid}); managers suspended`);
    expect(existsSync(home.app)).toBe(false);
  }, 70_000);

  test("a second host never starts while the old pid still runs, even with the socket closed", async () => {
    const { bin } = fakeClaudeBin();
    const env = hostEnv(bin);
    const pid = await startHost(env);
    await startBusyManager();
    await hostCall({ verb: "shutdown", args: {} }); // socket closed, still stopping (busy child)
    await Bun.sleep(300);
    const serve = Bun.spawn([process.execPath, join(REPO, "src", "cli.ts"), "host", "serve"], { cwd: REPO, env, stdout: "pipe", stderr: "pipe" });
    spawned.push(serve.pid);
    const [err, code] = await Promise.all([new Response(serve.stderr).text(), serve.exited]);
    expect(code).not.toBe(0);
    expect(err).toContain(`host pid ${pid} is still running`);
    expect(alive(pid)).toBe(true);
    process.kill(pid, "SIGTERM"); // stopping: exits at once
    expect(await gone(pid, PROMPT_MS)).toBe(true);
  }, 30_000);
});
