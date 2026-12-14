import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Checkpointer } from "../src/brain/brain.checkpoint.ts";
import { CANCELLED_CAUSE, defaultRun } from "../src/claude/claude.oneshot.ts";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { MIN_CLAUDE } from "../src/host/health.context.ts";
import { hostCall, pingHost } from "../src/host/host.client.ts";
import { SHUTDOWN_STOP_TIMEOUT_MS, startManagerHost, type DaemonHandle } from "../src/host/host.daemon.ts";
import { STOP_SIGINT_AFTER_MS } from "../src/host/chat.timeouts.ts";
import { endHost } from "../src/host/host.restart.ts";
import { hostPidPath } from "../src/host/host.paths.ts";
import { loadState } from "../src/host/host.state.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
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
  test("a stopping host is waited for, then SIGTERM, then SIGKILL after the grace; a host that exits in time gets no signal", async () => {
    const sent: string[] = [];
    let living = true;
    const deps = { alive: () => living, isHost: () => true, signal: (_p: number, s: NodeJS.Signals) => void sent.push(s), waitMs: 50, graceMs: 50, killWaitMs: 50 };
    await expect(endHost(4242, true, deps)).rejects.toThrow("host pid 4242 is still stopping");
    expect(sent).toEqual(["SIGTERM", "SIGKILL"]);
    sent.length = 0;
    await endHost(4242, true, { ...deps, signal: (_p, s) => (sent.push(s), void (living = s !== "SIGTERM")) });
    expect(sent).toEqual(["SIGTERM"]);
    sent.length = 0;
    await endHost(4242, true, deps); // living is false now
    expect(sent).toEqual([]);
  });

  test("a host that is not stopping gets SIGTERM first (its stop request); SIGKILL only after a grace past the shutdown deadline", async () => {
    const sent: { sig: string; at: number }[] = [];
    const t0 = Date.now();
    let living = true;
    const deps = { alive: () => living, isHost: () => true, signal: (_p: number, sig: NodeJS.Signals) => void (sent.push({ sig, at: Date.now() - t0 }), sig === "SIGKILL" && (living = false)), waitMs: 60_000, graceMs: 300, killWaitMs: 50 };
    await endHost(4242, false, deps);
    expect(sent.map((x) => x.sig)).toEqual(["SIGTERM", "SIGKILL"]);
    expect(sent[0]!.at).toBeLessThan(1000); // no wait for a stop that was never asked
    expect(sent[1]!.at).toBeGreaterThanOrEqual(300);
    const { HOST_TERM_GRACE_MS } = await import("../src/host/host.restart.ts");
    expect(HOST_TERM_GRACE_MS).toBeGreaterThan(SHUTDOWN_STOP_TIMEOUT_MS);
  });

  test("a pid that is no longer the host is never signalled", async () => {
    const sent: string[] = [];
    await endHost(4242, false, { alive: () => true, isHost: () => false, signal: (_p, s) => void sent.push(s), waitMs: 50, graceMs: 50, killWaitMs: 50 });
    expect(sent).toEqual([]);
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
    expect(alive(old)).toBe(false);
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
