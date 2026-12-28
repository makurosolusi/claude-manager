import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { childPaths } from "../src/host/chat.stdio.ts";
import { MIN_CLAUDE } from "../src/host/health.context.ts";
import { HostDownError, hostCall, pingHost } from "../src/host/host.client.ts";
import { ensureHost, HOST_HEAR_MS, HOST_WEDGED_MS, hostSpawnArgv, isHostProcess, stopWedgedHost, wedgedLongEnough, type WedgeDeps } from "../src/host/host.ensure.ts";
import { replaceHost, restartHostReport } from "../src/host/host.restart.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { checkpointPath } from "../src/host/manager.checkpoint.ts";
import { ensureHostDir, hostDir, hostLogPath, hostPidPath, hostSockPath, hostStartsPath, hostStatePath } from "../src/host/host.paths.ts";
import { hostKeyPath, writeHostKey } from "../src/host/host.key.ts";
import { listenPipe } from "../src/host/host.pipe.ts";
import { pidAlive } from "../src/storage/file.lock.owner.ts";
import { readDecisions } from "../src/policy/decisions.log.ts";
import { useTempHome } from "./test.home.ts";
import { isWin, posixOnly } from "./test.platform.ts";

// Autopilot's wedged-host recovery: a host alive but silent for 2 min is made to leave; its chats keep running (Unix).

const home = useTempHome();
const unix = posixOnly("signals, process groups and a `sh` stand-in for claude");
const procs: Bun.Subprocess[] = [];
afterEach(() => {
  for (const p of procs.splice(0)) p.kill("SIGKILL");
});

const HOST = 5000; // test-only pids
const mgr = (id: string, pid: number | null) => ({ id, pid, cwd: "/tmp/x", restarts: [] });
const markerPath = () => join(hostDir(), "unanswered.json");
const servers: { stop: (closeActive?: boolean) => unknown }[] = [];
// Awaited: a Windows pipe frees its name only once closed, and the next test listens on the same one.
afterEach(async () => void (await Promise.all(servers.splice(0).map((s) => s.stop(true)))));

/** A process whose command line reads like the host's ("… host serve"); host.pid names it and the marker says it was already seen silent 2 min ago. */
function silentHost(): Bun.Subprocess {
  ensureHostDir();
  // A process whose command line says `host serve` (bun, not bash: a runner's `bash` may be WSL's, which exits at once).
  const p = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 30000)", "host", "serve"], { stdout: "ignore", stderr: "ignore" });
  procs.push(p);
  writeFileSync(hostPidPath(), `${p.pid}\n`);
  writeFileSync(markerPath(), `${p.pid} ${Date.now() - HOST_WEDGED_MS - 1} 1\n`);
  return p;
}

/** A fake host socket answering `ping` after `delayMs`; the first `ignore` connections get no answer at all. */
function fakeHost(delayMs: number, ignore = 0) {
  let n = 0;
  const socket = {
    data(s: { write(d: Uint8Array): number }, chunk: Uint8Array) {
      if (n++ < ignore) return;
      const { id } = JSON.parse(new TextDecoder().decode(chunk).split("\n")[0]!) as { id: string };
      const reply = { type: "reply", id, ok: true, result: { pid: 4242, startedAt: new Date().toISOString(), uptimeMs: 1 } };
      setTimeout(() => s.write(Buffer.from(`${JSON.stringify(reply)}\n`)), delayMs);
    },
  };
  // The host's transport: a named pipe on Windows (host.pipe.ts).
  if (!isWin) return void servers.push(Bun.listen({ unix: hostSockPath(), socket }));
  const pipe = listenPipe(hostSockPath(), socket, { key: writeHostKey(hostKeyPath(hostSockPath())) }); // the key clients read
  servers.push(pipe);
  return pipe.ready;
}

/** ensureHost, killing any host it might have spawned so a failing test leaves nothing running. */
async function ensure(): Promise<unknown> {
  const res = await ensureHost({ allowStart: true }).catch((err: unknown) => err);
  if (!(res instanceof Error) && (res as { started: boolean }).started) process.kill((res as { pid: number }).pid, "SIGTERM");
  return res;
}

describe("wedged host", () => {
  test("two separate sightings at least 2 min apart are required; another pid starts over", () => {
    ensureHostDir();
    const t = 1_000_000;
    expect(wedgedLongEnough(HOST, t)).toBe(false); // one sighting is never enough
    expect(wedgedLongEnough(HOST, t + HOST_WEDGED_MS - 1)).toBe(false); // second sighting, too soon
    expect(wedgedLongEnough(HOST, t + HOST_WEDGED_MS)).toBe(true);
    expect(wedgedLongEnough(HOST + 1, t + 10 * HOST_WEDGED_MS)).toBe(false);
    writeFileSync(markerPath(), `${HOST} ${t}\n`); // unparseable (old shape): starts over as a first sighting
    expect(wedgedLongEnough(HOST, t + 10 * HOST_WEDGED_MS)).toBe(false);
  });

  test("a marker that can't be read fails with its path", () => {
    mkdirSync(markerPath(), { recursive: true });
    expect(() => wedgedLongEnough(HOST)).toThrow(`read wedged-host marker ${markerPath()}`);
  });

  test("only the host is signalled, never its manager children (the next host adopts them); recorded", async () => {
    ensureHostDir();
    writeFileSync(hostStatePath(), JSON.stringify({ version: 1, managers: [mgr("sess-a", 101), mgr("sess-b", 102)], pins: {} }));
    const killed: [number, string][] = [];
    let hostUp = true;
    const d: WedgeDeps = {
      kill: (pid, sig) => {
        killed.push([pid, sig]);
        if (pid === HOST) hostUp = false;
      },
      alive: (pid) => pid === HOST && hostUp,
    };
    await stopWedgedHost(HOST, d);
    expect(killed).toEqual([[HOST, isWin ? "SIGTERM" : "SIGUSR2"]]);
    const [dec] = readDecisions().items;
    expect(dec).toMatchObject({ worker: "autopilot", decision: "did-it-myself", summary: "autopilot recovered" });
    expect(dec!.reason).toContain(`replacing host pid ${HOST}`);
    expect(dec!.reason).toContain("ended at once, without a handover");
  });

  test("autopilot off: a long-silent host process is reported, never killed", async () => {
    const p = silentHost();
    writeFileSync(join(home.app, "config.json"), '{"autopilot": false}');
    const err = await ensure();
    expect(err).toBeInstanceOf(HostDownError);
    expect((err as Error).message).toEndWith("replace it with: claude-manager host restart"); // never `kill`: that ends every chat
    expect(pidAlive(p.pid)).toBe(true);
    expect(readDecisions().items).toEqual([]);
  });

  test("a slow but alive host that answers the last 8 s ping is never killed; the marker goes", async () => {
    const p = silentHost();
    await fakeHost(1500); // misses both 1 s probes, answers the patient one
    await Bun.sleep(200); // the child is listed once it started
    expect({ alive: pidAlive(p.pid), host: isHostProcess(p.pid) }).toEqual({ alive: true, host: true }); // the fixture passes for a host
    expect(await ensure()).toEqual({ started: false, pid: 4242 });
    expect(pidAlive(p.pid)).toBe(true);
    expect(existsSync(markerPath())).toBe(false);
    expect(readDecisions().items).toEqual([]);
  }, 15_000);

  unix.test("a host that can't be ended: HostDownError naming its pid, host.pid stays, nothing spawned, the log says what was tried", async () => {
    const p = silentHost();
    await Bun.sleep(200); // the child is listed once it started
    const real = process.kill.bind(process);
    const spy = spyOn(process, "kill").mockImplementation((pid, sig) => {
      if (pid === p.pid && sig !== 0) throw new Error("test-only: EPERM");
      return real(pid, sig);
    });
    let err: unknown;
    try {
      err = await ensure();
    } finally {
      spy.mockRestore();
    }
    expect(err).toBeInstanceOf(HostDownError);
    expect((err as Error).message).toContain(`host pid ${p.pid} does not answer and still runs`);
    expect(readFileSync(hostPidPath(), "utf8").trim()).toBe(String(p.pid));
    expect(existsSync(hostStartsPath())).toBe(false);
    const log = readFileSync(hostLogPath(), "utf8");
    expect(log).toContain("SIGKILL to pid");
    expect(log).toContain("asked to leave and then sent SIGKILL; no new host was started");
    expect(readDecisions().items).toEqual([]); // not "recovered"
  }, 60_000);

  test("only `host serve` as whole arguments is a host", async () => {
    const win = (command: string) => isHostProcess(HOST, "win32", () => ({ exitCode: 0, stdout: JSON.stringify({ ProcessId: HOST, ParentProcessId: 1, CommandLine: command }), stderr: "" }));
    const cases = [["claude-manager host serve", true], ["host serve", true], ["claude-manager host serve --x", true], ["claude-manager dashboard --host server1", false], ["claude-manager host server1", false], ["claude-manager --host serve", false], ["", true]] as const;
    expect(cases.map(([c]) => [c, win(c)])).toEqual(cases.map((c) => [...c]));
    for (const [args, host] of [[["host", "serve", "x"], true], [["dashboard", "--host", "server1"], false]] as const) {
      const p = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 30000)", "--", ...args], { stdout: "ignore", stderr: "ignore" });
      procs.push(p);
      await Bun.sleep(200); // listed once it started
      expect(isHostProcess(p.pid)).toBe(host);
    }
  });

  test("a host answering the in-lock ping clears the marker", async () => {
    const p = silentHost();
    await fakeHost(0, 1); // the first probe (outside the lock) gets nothing, the in-lock one an answer
    expect(await ensure()).toEqual({ started: false, pid: 4242 });
    expect(pidAlive(p.pid)).toBe(true);
    expect(existsSync(markerPath())).toBe(false);
  }, 15_000);
});

/**
 * test-only: a real `host serve` running one chat that stays mid-turn, on a fake claude that logs every signal it gets.
 * `old`: a host from before SIGUSR2 meant anything (its handler is never installed).
 * `slowHandoffMs`: its handover takes that long, as with a busy terminal chat.
 */
async function realHostWithChat({ old = false, slowHandoffMs = 0 } = {}) {
  const dir = join(home.home, "bin");
  const [signals, wrap, bin, preload, block, fixture] = ["signals", "wrap.ts", "claude", "preload.ts", "block", "busy.jsonl"].map((f) => join(dir, f)) as [string, string, string, string, string, string];
  const cwd = join(home.home, "proj");
  for (const d of [dir, cwd]) mkdirSync(d, { recursive: true });
  writeFileSync(wrap, [
    `import { appendFileSync } from "node:fs";`,
    `for (const s of ["SIGINT", "SIGTERM", "SIGHUP", "SIGUSR2"]) process.on(s, () => { appendFileSync(${JSON.stringify(signals)}, s + "\\n"); process.exit(0); });`,
    `await import(${JSON.stringify(join(import.meta.dir, "fixtures", "fake-claude.ts"))});`,
  ].join("\n"));
  writeFileSync(bin, [
    "#!/bin/sh", 'case "$*" in', `  *--version*) echo "${MIN_CLAUDE} (Claude Code)"; exit 0;;`, "  *agents*) echo '[]'; exit 0;;", "  *--json-schema*) exit 1;;", "esac",
    `exec "${process.execPath}" "${wrap}" "$@"`,
  ].join("\n") + "\n");
  chmodSync(bin, 0o755);
  // Loaded into the host: once the `block` file holds a number of ms, its event loop is blocked for that long.
  writeFileSync(preload, [
    `import { existsSync, readFileSync, rmSync } from "node:fs";`,
    `const f = ${JSON.stringify(block)};`,
    `setInterval(() => { if (!existsSync(f)) return; const end = Date.now() + Number(readFileSync(f, "utf8")); rmSync(f); while (Date.now() < end); }, 20).unref();`,
    ...(old ? [`const on = process.on; process.on = function (s, ...a) { return s === "SIGUSR2" ? this : on.call(this, s, ...a); };`] : []),
    ...(slowHandoffMs ? [
      `const { ManagerRegistry: R } = await import(${JSON.stringify(join(import.meta.dir, "..", "src", "host", "manager.registry.ts"))});`,
      `const was = R.prototype.handoffAll; R.prototype.handoffAll = async function (...a) { await Bun.sleep(${slowHandoffMs}); return was.apply(this, a); };`,
    ] : []),
  ].join("\n"));
  const lines = readFileSync(join(import.meta.dir, "fixtures", "stream-json", "multi-turn.jsonl"), "utf8").split("\n").slice(0, 4);
  writeFileSync(fixture, [...lines, JSON.stringify({ __cue: "sleep", ms: 60_000 })].join("\n") + "\n");
  process.env.CLAUDE_MANAGER_CLAUDE_BIN = bin; // also for the host ensureHost starts; restored after each test
  process.env.FAKE_CLAUDE_FIXTURE = fixture;
  const host = Bun.spawn(hostSpawnArgv().toSpliced(1, 0, "--preload", preload), { cwd: home.home, env: process.env, detached: true, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  procs.push(host);
  await until("the host", async () => (await pingHost()) !== null);
  const { id } = await hostCall<ManagerRecord>({ verb: "start", args: { cwd: realpathSync(cwd), prompt: "hello" } });
  const childPid = async () => (await hostCall<{ manager: ManagerRecord }>({ verb: "status", args: { managerId: id } })).manager.pid;
  await until("the chat's checkpoint", async () => (await childPid()) !== null && existsSync(checkpointPath(id)));
  const child = (await childPid())!;
  left.push(child);
  await Bun.sleep(300); // mid-turn from here on
  return {
    host, child,
    /** Blocks the host's event loop for `ms`, from now on. */
    block: async (ms: number) => {
      writeFileSync(`${block}.tmp`, String(ms));
      renameSync(`${block}.tmp`, block);
      await until("the block", () => !existsSync(block));
    },
    handedOff: () => existsSync(childPaths(id).handoff),
    /** The chat's process is the very one it was and got no signal; the host is gone. */
    untouched: () => {
      expect({ child: pidAlive(child), signals: existsSync(signals) ? readFileSync(signals, "utf8") : "", host: pidAlive(host.pid) }).toEqual({ child: true, signals: "", host: false });
    },
    /** The next host runs the chat on the same process. */
    adopted: async (pid?: number) => {
      const next = pid ?? (await ensureHost({ allowStart: true })).pid;
      left.push(next);
      expect(next).not.toBe(host.pid);
      expect(await childPid()).toBe(child);
      expect((await pingHost())?.boot?.reattached).toBe(1);
      expect(pidAlive(child)).toBe(true);
    },
  };
}

const left: number[] = [];
const savedEnv = { bin: process.env.CLAUDE_MANAGER_CLAUDE_BIN, fixture: process.env.FAKE_CLAUDE_FIXTURE };
const restore = (key: string, was: string | undefined) => void (was === undefined ? delete process.env[key] : (process.env[key] = was));
afterEach(async () => {
  restore("CLAUDE_MANAGER_CLAUDE_BIN", savedEnv.bin);
  restore("FAKE_CLAUDE_FIXTURE", savedEnv.fixture);
  const pids = left.splice(0).reverse(); // the host first: it would resume a chat that dies
  for (const pid of pids) if (pidAlive(pid)) process.kill(pid, "SIGKILL");
  await until("the processes to end", () => !pids.some(pidAlive));
});

async function until(what: string, ok: () => boolean | Promise<boolean>, ms = 15_000): Promise<void> {
  for (const end = Date.now() + ms; !(await ok()); await Bun.sleep(25)) if (Date.now() > end) throw new Error(`waited ${ms} ms for ${what}`);
}

/** The real system, without the stack sample; `sent` collects the signals. */
const realDeps = (sent: string[], over: Partial<WedgeDeps> = {}): WedgeDeps => ({ kill: (pid, sig) => (sent.push(sig), void process.kill(pid, sig)), alive: pidAlive, ...over });
const reason = () => readDecisions().items[0]!.reason;

describe("wedged host, real processes: the chat keeps running", () => {
  unix.test("the host hears it: it hands the chat over, and the next host adopts it", async () => {
    const h = await realHostWithChat();
    const sent: string[] = [];
    await stopWedgedHost(h.host.pid, realDeps(sent));
    expect(sent).toEqual(["SIGUSR2"]);
    expect(await h.host.exited).toBe(0);
    expect(existsSync(hostPidPath())).toBe(false);
    expect(h.handedOff()).toBe(true);
    h.untouched();
    expect(reason()).toContain("heard the request to leave and handed its chats over");
    await h.adopted();
  }, 60_000);

  unix.test("its event loop is blocked: it is killed after the short wait, and the chat is adopted from its checkpoint", async () => {
    const h = await realHostWithChat();
    await h.block(60_000);
    const sent: string[] = [];
    const from = performance.now();
    await stopWedgedHost(h.host.pid, realDeps(sent, { hearMs: 1500 }));
    expect(performance.now() - from).toBeLessThan(5000); // never the handoff deadline
    expect(sent).toEqual(["SIGUSR2", "SIGKILL"]);
    await h.host.exited;
    expect(h.host.signalCode).toBe("SIGKILL");
    expect(h.handedOff()).toBe(false);
    h.untouched();
    expect(reason()).toContain("did not hear the request to leave within 1.5 s and was ended; its chats are taken over from their checkpoints");
    await h.adopted();
  }, 60_000);

  unix.test("ensureHost, with its real waits: a host slow past every ping wakes, hands over and is not killed; a second caller only waits", async () => {
    const h = await realHostWithChat();
    writeFileSync(markerPath(), `${h.host.pid} ${Date.now() - HOST_WEDGED_MS - 1} 1\n`);
    await h.block(20_000); // the pings take 10 s and the stack sample a few more
    const [a, b] = await Promise.all([ensureHost({ allowStart: true }), ensureHost({ allowStart: true, explicit: false })]);
    left.push(a.pid);
    expect([a.started, b.started].sort()).toEqual([false, true]);
    expect(b.pid).toBe(a.pid); // one new host
    expect(await h.host.exited).toBe(0);
    expect(h.host.signalCode).toBeNull();
    h.untouched();
    expect(readDecisions().items).toHaveLength(1);
    expect(reason()).toContain("heard the request to leave and handed its chats over");
    await h.adopted(a.pid);
  }, 90_000);

  unix.test("SIGUSR2 twice is one handover; a SIGTERM after it makes the host exit at once, the chat still untouched", async () => {
    for (const [sigs, code] of [[["SIGUSR2", "SIGUSR2"], 0], [["SIGUSR2", "SIGTERM"], 1]] as const) {
      const h = await realHostWithChat({ slowHandoffMs: 2000 });
      for (const s of sigs) {
        process.kill(h.host.pid, s);
        await until("the host to say it is leaving", () => existsSync(join(hostDir(), "leaving")));
      }
      expect(await h.host.exited).toBe(code);
      h.untouched();
      expect(h.handedOff()).toBe(code === 0); // cut short: adopted from its checkpoint
      expect(readFileSync(hostLogPath(), "utf8").includes("stopping now during a handoff: children are left for the next host")).toBe(code === 1);
      await h.adopted();
      for (const pid of left.splice(0).reverse()) process.kill(pid, "SIGKILL");
      rmSync(hostLogPath());
    }
  }, 90_000);

  unix.test("a host from before the signal dies of it at once, and the chat is adopted from its checkpoint", async () => {
    const h = await realHostWithChat({ old: true });
    const sent: string[] = [];
    await stopWedgedHost(h.host.pid, realDeps(sent));
    expect(sent).toEqual(["SIGUSR2"]);
    await h.host.exited;
    expect(h.host.signalCode).toBe("SIGUSR2");
    expect(h.handedOff()).toBe(false);
    h.untouched();
    expect(reason()).toContain("ended at once, without a handover; its chats are taken over from their checkpoints");
    await h.adopted();
  }, 60_000);
});

/** Runs `fn` and returns its result plus every signal this process sent meanwhile, as [pid, signal] (a group is a negative pid). */
async function signalsOf<T>(fn: () => Promise<T>): Promise<{ sent: [number, string][]; result: T }> {
  const sent: [number, string][] = [];
  const kill = process.kill.bind(process);
  const spy = spyOn(process, "kill").mockImplementation((pid, sig) => (sig !== 0 && sent.push([pid, String(sig)]), kill(pid, sig)));
  try {
    return { result: await fn(), sent };
  } finally {
    spy.mockRestore();
  }
}
const groupOf = (pid: number) => Number(Bun.spawnSync(["ps", "-o", "pgid=", "-p", String(pid)]).stdout.toString());

describe("host restart, real processes: the chat keeps running", () => {
  unix.test("the host answers: a handoff on request and no signal; the chat is not in the host's process group", async () => {
    const h = await realHostWithChat();
    expect([groupOf(h.host.pid), groupOf(h.child)]).toEqual([h.host.pid, h.child]);
    const { sent, result } = await signalsOf(() => restartHostReport());
    left.push(result!.pid);
    expect(sent).toEqual([]);
    expect(await h.host.exited).toBe(0);
    h.untouched();
    expect(result!.report).toMatchObject({ reattached: 1, cut: 0, workLost: 0 });
    await h.adopted(result!.pid);
  }, 60_000);

  unix.test("the host is silent but wakes: SIGUSR2 to it alone, then a handover", async () => {
    const h = await realHostWithChat();
    await h.block(6000);
    const { sent, result } = await signalsOf(() => restartHostReport());
    left.push(result!.pid);
    expect(sent).toEqual([[h.host.pid, "SIGUSR2"]]);
    expect(await h.host.exited).toBe(0);
    h.untouched();
    expect(result!.report).toMatchObject({ reattached: 1, cut: 0, workLost: 0 });
    expect(readFileSync(hostLogPath(), "utf8")).toContain(`restart: replacing host pid ${h.host.pid}, not answering: it heard the request to leave and handed its chats over`);
    expect(readDecisions().items).toEqual([]); // the owner's restart, not autopilot's
    await h.adopted(result!.pid);
  }, 60_000);

  unix.test("the host is frozen: SIGKILL to it alone after the real hear time, and the chat is adopted from its checkpoint", async () => {
    const h = await realHostWithChat();
    await h.block(120_000);
    const from = performance.now();
    const { sent, result } = await signalsOf(() => restartHostReport());
    left.push(result!.pid);
    expect(performance.now() - from).toBeGreaterThan(HOST_HEAR_MS);
    expect(sent).toEqual([[h.host.pid, "SIGUSR2"], [h.host.pid, "SIGKILL"]]);
    h.untouched();
    await h.adopted(result!.pid);
  }, 90_000);

  unix.test("the host took the handoff request and hangs past its deadline: SIGKILL alone, the chat untouched", async () => {
    const h = await realHostWithChat({ slowHandoffMs: 60_000 });
    await hostCall({ verb: "shutdown", args: { handoff: true } });
    await until("the host to say it is leaving", () => existsSync(join(hostDir(), "leaving")));
    const { sent } = await signalsOf(() => replaceHost(h.host.pid, true, 1000)); // 1 s stands in for HANDOFF_EXIT_WAIT_MS
    expect(sent).toEqual([[h.host.pid, "SIGKILL"]]);
    await h.host.exited;
    h.untouched();
    expect(readFileSync(hostLogPath(), "utf8")).toContain("still running 1 s after it was asked to stop: it heard the request to leave but was not done by its deadline and was ended");
    await h.adopted();
  }, 60_000);
});
