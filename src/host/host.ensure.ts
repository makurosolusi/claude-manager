import { closeSync, existsSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../cli.error.ts";
import { autopilotOn, recordAutopilot } from "../policy/autopilot.record.ts";
import { canApplyHook, DEV_POLICY_ENV, hookCommand } from "../policy/policy.hook.ts";
import { launchHidden } from "../machine/launch.win.ts";
import { winProcess, type WinProcRun } from "../machine/process.list.win.ts";
import { processCommandOf } from "../system/proc.info.ts";
import { withFileLock } from "../storage/file.lock.ts";
import { pidAlive } from "../storage/file.lock.owner.ts";
import { HostDownError, pingHost } from "./host.client.ts";
import { PTY_DRAIN_MAX_MS } from "./host.busy.ts";
import { HANDOFF_HOOK_TIMEOUT_MS } from "./host.restart.files.ts";
import { captureWedgeSample, WEDGE_SAMPLE_TIMEOUT_MS } from "./host.sample.ts";
import { sockPathProblem } from "./host.socket.ts";
import type { PingResult } from "./host.types.ts";
import { ensureHostDir, hostDir, hostEnsureLockPath, hostLogPath, hostPidPath, hostSockPath, hostStoppedPath, removeHostSock } from "./host.paths.ts";
import { hostLog, logTail, readPid, readStarts, writeStarts } from "./host.state.ts";

/** Restart cap (PLAN/10 §1.5): at most this many spawns per window, then ensureHost throws with the last cause. */
export const HOST_START_CAP = 3;
export const HOST_START_WINDOW_MS = 60_000;
/** A spawned host must answer `ping` within this time. */
export const HOST_START_TIMEOUT_MS = 10_000;
const POLL_MS = 100;
const PROBE_TIMEOUT_MS = 1000;
const SERVE_ARGS = ["host", "serve"] as const;

export const HOST_SOURCE_ERROR = `the claude-manager host must run from the installed binary; set ${DEV_POLICY_ENV}=1 to run it from source for development`;

/** argv that starts the host daemon: `<binary> host serve`, or from source (dev opt-in only) `<bun> <flags> <src/cli.ts> host serve`. */
export function hostSpawnArgv(): string[] {
  if (!canApplyHook()) throw new CliError(HOST_SOURCE_ERROR, 1, "conflict");
  const { command, args } = hookCommand(process.execPath, false, SERVE_ARGS);
  return [command, ...args];
}

/** `host serve` as two whole arguments: `dashboard --host server1` is no host. */
const SERVE_COMMAND = new RegExp(`(^|\\s)${SERVE_ARGS.join(" ")}(\\s|$)`);

/**
 * True when `pid` runs `… host serve` (guards against a recycled pid in a stale host.pid). On Windows a failed process
 * listing, or a live pid whose command line Windows does not show, answers true: a live host's pid and socket files must
 * never be deleted on a guess. The listing is fresh: an older one may predate the host.
 */
export function isHostProcess(pid: number, platform: string = process.platform, run?: WinProcRun): boolean {
  if (platform === "win32") {
    try {
      const p = winProcess(pid, { fresh: true, run });
      return p !== null && (!p.command || SERVE_COMMAND.test(p.command));
    } catch (err) {
      hostLog(`host pid ${pid}: could not read its command line, treating it as the host: ${err instanceof Error ? err.message : String(err)}`);
      return true;
    }
  }
  return SERVE_COMMAND.test(processCommandOf(pid) ?? "");
}

function withCause(text: string): string {
  const tail = logTail();
  return tail ? `${text}: ${tail}` : text;
}

/** A live host process that has not answered for this long is wedged: autopilot stops it so ensure can respawn it. */
export const HOST_WEDGED_MS = 120_000;
/** Last, patient ping before a wedged host is stopped: a slow but alive host answers within this and is kept. */
export const HOST_WEDGED_PROBE_MS = 8000;
/** Deadline of a host's handoff: the handoff hooks, then a busy terminal manager's quiet-wait, plus a margin. */
export const HANDOFF_TIMEOUT_MS = HANDOFF_HOOK_TIMEOUT_MS + PTY_DRAIN_MAX_MS + 10_000;
/**
 * "Leave, and hand your work over": what a silent host gets, never SIGTERM, which is a full stop that ends every chat.
 * `host serve` answers it with a handoff; a host too old to know it dies of it at once (the signal's default), which cuts
 * no chat child either. Windows has no such signal: there the host is ended at once (any signal is a TerminateProcess),
 * its chats end with it (their pipes break) and the next host lists them as cut by a host restart.
 */
const LEAVE_SIGNAL: NodeJS.Signals = process.platform === "win32" ? "SIGTERM" : "SIGUSR2";
/** How long a silent host has to show that it heard the signal (`leaving`); a frozen event loop never does and is killed. */
export const HOST_HEAR_MS = 15_000;
/** How long a host that heard may take to be gone: its whole handoff deadline, plus the state save. */
const HOST_LEAVE_MS = HANDOFF_TIMEOUT_MS + 5000;
/** How long a SIGKILLed host may take to be gone. */
export const HOST_KILL_WAIT_MS = 3000;

const leavingPath = () => join(hostDir(), "leaving");

/**
 * The host's sign that it is on its way out (`<pid> handoff|stop`), written first thing when a stop begins, so another
 * process can tell a host that heard from a frozen one. It stays after the exit; the next host removes it at boot.
 */
export function markLeaving(handoff: boolean): void {
  writeFileSync(leavingPath(), `${process.pid} ${handoff ? "handoff" : "stop"}\n`, { mode: 0o600 });
}
export const clearLeaving = (): void => rmSync(leavingPath(), { force: true });

/** How host `pid` said it is leaving, or null while it showed no sign. */
function leaving(pid: number): "handoff" | "stop" | null {
  try {
    const seen = /^(\d+) (handoff|stop)\n$/.exec(readFileSync(leavingPath(), "utf8"));
    return seen && Number(seen[1]) === pid ? (seen[2] as "handoff" | "stop") : null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`read the leaving marker of host pid ${pid} (${leavingPath()}): ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
}

const wedgedPath = () => join(hostDir(), "unanswered.json");
const clearWedged = () => rmSync(wedgedPath(), { force: true });

/**
 * Records one sighting of host `pid` not answering and returns true once there were at least two separate sightings
 * HOST_WEDGED_MS or more apart. The sightings live in a marker file `<pid> <first ms> <count>` (callers are separate
 * CLI runs); a marker naming another pid, or unparseable, starts over. `ensureHost` drops it whenever a ping answers.
 */
export function wedgedLongEnough(pid: number, now = Date.now()): boolean {
  const path = wedgedPath();
  let text = "";
  try {
    if (existsSync(path)) text = readFileSync(path, "utf8");
  } catch (err) {
    throw new Error(`read wedged-host marker ${path}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
  const seen = /^(\d+) (\d+) (\d+)$/.exec(text.trim());
  const first = seen && Number(seen[1]) === pid ? Number(seen[2]) : now;
  const count = seen && Number(seen[1]) === pid ? Number(seen[3]) + 1 : 1;
  try {
    writeFileSync(path, `${pid} ${first} ${count}\n`, { mode: 0o600 });
  } catch (err) {
    throw new Error(`write wedged-host marker ${path}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
  return count >= 2 && now - first >= HOST_WEDGED_MS;
}

/** What `makeHostLeave` needs of the system; tests pass fakes. */
export interface WedgeDeps {
  kill: (pid: number, signal: NodeJS.Signals) => void;
  alive: (pid: number) => boolean;
  /** Still the host (`… host serve`)? Checked before each signal, so a recycled pid is never signalled. Fakes may leave it out. */
  isHost?: (pid: number) => boolean;
  /** Takes a stack sample of the host before it is stopped; never throws. Absent: none is taken. */
  sample?: (pid: number) => Promise<unknown>;
  /** test-only: replaces HOST_HEAR_MS. */
  hearMs?: number;
  /** Replaces HOST_LEAVE_MS: 0 for a host that already had its deadline; tests shorten it. */
  leaveMs?: number;
}

const REAL_WEDGE: WedgeDeps = { kill: (pid, sig) => process.kill(pid, sig), alive: pidAlive, isHost: (pid) => isHostProcess(pid), sample: (pid) => captureWedgeSample(pid) };

/**
 * Makes a host leave without cutting its chats and says how that went ("it …"). It gets LEAVE_SIGNAL once: a slow host hears it,
 * says so (`leaving`) and has its whole handoff deadline; one that shows no sign within HOST_HEAR_MS is frozen and gets
 * SIGKILL, as does one that outlasts the deadline. Only the host process is signalled, never its children. Chat children
 * run in their own process groups on files, not pipes, so they outlive it either way; the next host adopts each from its
 * handoff, else from its checkpoint (manager.checkpoint.ts) or, without one, reaps it at boot after checking its command
 * line (`reapOrphans`). A terminal chat can't outlive a killed host, which owns its PTY: the next one lists it as cut.
 * A host that already gave the sign gets no second one: a caller that takes over from one that died waiting only waits on.
 */
export async function makeHostLeave(hostPid: number, d: WedgeDeps): Promise<string> {
  const { hearMs = HOST_HEAR_MS, leaveMs = HOST_LEAVE_MS, isHost = () => true } = d;
  const signal = (pid: number, sig: NodeJS.Signals) => {
    try {
      d.kill(pid, sig);
    } catch (err) {
      hostLog(`host ${hostPid}: ${sig} to pid ${pid} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  if (!leaving(hostPid)) {
    if (d.sample) await d.sample(hostPid); // before any signal: a restart destroys the frozen stack
    if (!d.alive(hostPid) || !isHost(hostPid)) return "it had already ended by itself";
    signal(hostPid, LEAVE_SIGNAL);
  }
  for (const end = Date.now() + hearMs; d.alive(hostPid) && !leaving(hostPid) && Date.now() < end;) await Bun.sleep(POLL_MS);
  const heard = leaving(hostPid);
  if (heard) for (const end = Date.now() + leaveMs; d.alive(hostPid) && Date.now() < end;) await Bun.sleep(POLL_MS);
  const late = d.alive(hostPid) && isHost(hostPid);
  if (late) signal(hostPid, "SIGKILL");
  const chats = process.platform === "win32" ? "its chats ended with it and the new host lists them" : "its chats are taken over from their checkpoints";
  return heard
    ? late ? `it heard the request to leave but was not done by its deadline and was ended; what it had not handed over is taken over from its checkpoints`
      : heard === "handoff" ? "it heard the request to leave and handed its chats over" : "it was already stopping, chats included, and finished that"
    : late ? `it did not hear the request to leave within ${hearMs / 1000} s and was ended; ${chats}` : `it ended at once, without a handover; ${chats}`;
}

/**
 * Autopilot replaces a wedged host: `makeHostLeave`, then a log line and a decision that say what happened. Runs under
 * the ensure lock, so a second ensure caller can't spawn a host while this one stops it. Throws, naming the pid, when the
 * host is still there HOST_KILL_WAIT_MS later: its files must stay and no second host may start.
 */
export async function stopWedgedHost(hostPid: number, d: WedgeDeps = REAL_WEDGE): Promise<void> {
  const how = await makeHostLeave(hostPid, d);
  const still = () => d.alive(hostPid) && (d.isHost?.(hostPid) ?? true);
  for (const end = Date.now() + HOST_KILL_WAIT_MS; still(); await Bun.sleep(POLL_MS)) {
    if (Date.now() < end) continue;
    const tried = `host pid ${hostPid} does not answer and still runs ${HOST_KILL_WAIT_MS / 1000} s after it was asked to leave and then sent SIGKILL; no new host was started`;
    hostLog(`autopilot: ${tried}`);
    throw new HostDownError(`claude-manager ${tried}`);
  }
  const detail = `replacing host pid ${hostPid}, unanswered for ${HOST_WEDGED_MS / 1000} s: ${how}`;
  hostLog(`autopilot: ${detail}`);
  await recordAutopilot("recovered", null, detail);
}

/**
 * Nobody answers on the socket: remove host.pid/host.sock left by a dead host. A live host process that doesn't answer
 * is reported; with `allowStart` and autopilot on, once it stayed silent for HOST_WEDGED_MS (two sightings) and misses
 * one last HOST_WEDGED_PROBE_MS ping, it is made to leave (`stopWedgedHost`) and respawned. Returns the ping when that last probe answered.
 */
async function cleanStale(allowStart: boolean): Promise<PingResult | null> {
  const pid = readPid();
  if (pid !== null && pidAlive(pid) && isHostProcess(pid)) {
    if (!wedgedLongEnough(pid) || !allowStart || !autopilotOn()) {
      throw new HostDownError(`claude-manager host pid ${pid} is running but not answering on ${hostSockPath()}; replace it with: claude-manager host restart`);
    }
    const slow = await pingHost({ timeoutMs: HOST_WEDGED_PROBE_MS });
    if (slow) {
      clearWedged();
      hostLog(`host pid ${pid} answered a slow ping; not restarting it`);
      return slow;
    }
    await stopWedgedHost(pid);
  } else if (pid !== null) hostLog(`removed stale host.pid (pid ${pid} is gone)`);
  rmSync(hostPidPath(), { force: true });
  removeHostSock();
  clearWedged();
  return null;
}

/**
 * Why no host can be spawned here, or null: a source run without the dev opt-in, or a socket path the host can't bind.
 * `host restart` checks it before it stops the running host, so a refused restart leaves that host running.
 */
export function startBlocker(): string | null {
  return canApplyHook() ? sockPathProblem(hostSockPath()) : HOST_SOURCE_ERROR;
}

/** Throws when HOST_START_CAP spawns already happened within the window; else records this one. */
function claimStart(now = Date.now()): void {
  const recent = readStarts().filter((t) => now - Date.parse(t) < HOST_START_WINDOW_MS);
  if (recent.length >= HOST_START_CAP) {
    const retryAt = new Date(Date.parse(recent[0]!) + HOST_START_WINDOW_MS).toISOString();
    const cause = logTail() || "no error in host.log";
    throw new HostDownError(
      `claude-manager host restart cap reached (${recent.length} starts in ${HOST_START_WINDOW_MS / 1000} s; next try after ${retryAt}). Last cause: ${cause}`,
      { cause: new Error(cause) },
    );
  }
  writeStarts([...recent, new Date(now).toISOString()]);
}

/** A started host: its pid, and why it ended (null while it runs). */
interface Started { pid: number; ended: () => string | null }

/**
 * Spawns the daemon in its own session so it survives the caller (Unix: detached; Windows: launchHidden, its own
 * hidden console); stdout/stderr appended to host.log. The Unix fd is O_APPEND, so it stays valid across rotation:
 * `hostLog` rotates by copy + truncate in place, never by rename.
 */
async function spawnHost(): Promise<Started> {
  const argv = hostSpawnArgv();
  if (process.platform === "win32") {
    const pid = await launchHidden(argv, { cwd: hostDir(), env: process.env, log: hostLogPath() });
    return { pid, ended: () => (pidAlive(pid) ? null : "its launcher ended") };
  }
  const fd = openSync(hostLogPath(), "a", 0o600);
  try {
    const proc = Bun.spawn(argv, { cwd: hostDir(), detached: true, stdin: "ignore", stdout: fd, stderr: fd, env: process.env });
    proc.unref();
    return { pid: proc.pid, ended: () => (proc.exitCode !== null || proc.signalCode !== null ? `${proc.signalCode ?? `code ${proc.exitCode}`}` : null) };
  } finally {
    closeSync(fd);
  }
}

async function waitForHost(proc: Started): Promise<number> {
  const deadline = Date.now() + HOST_START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const live = await pingHost({ timeoutMs: PROBE_TIMEOUT_MS });
    if (live) return live.pid;
    const ended = proc.ended();
    if (ended) throw new HostDownError(withCause(`claude-manager host exited during start (${ended})`));
    await Bun.sleep(POLL_MS);
  }
  throw new HostDownError(withCause(`claude-manager host (pid ${proc.pid}) did not answer within ${HOST_START_TIMEOUT_MS / 1000} s`));
}

/** Records that the owner stopped the host on purpose (0600, ISO time); background ticks then leave it down. */
export function markStoppedByOwner(): void {
  ensureHostDir();
  writeFileSync(hostStoppedPath(), `${new Date().toISOString()}\n`, { mode: 0o600 });
}

/** True while the owner's explicit stop is in force. */
export const isStoppedByOwner = (): boolean => existsSync(hostStoppedPath());

/** Forgets the owner's stop (an explicit start, run or action). */
export const clearStoppedByOwner = (): void => rmSync(hostStoppedPath(), { force: true });

/**
 * Makes sure one host is running. A live host (ping answers) is returned as is. Otherwise stale files are removed and,
 * when `allowStart`, a daemon is spawned (restart cap applies) and awaited. Without `allowStart`, or when the start
 * fails, throws HostDownError with the cause.
 *
 * `explicit` (default true) marks an owner action: it clears the "stopped by owner" marker first. A background caller
 * (the dashboard tick) passes `explicit: false`; while the marker exists it gets `{ started: false, pid: 0, stoppedByOwner: true }`
 * and nothing is spawned. A crash leaves no marker, so crash restarts are unchanged.
 *
 * `deliberate` marks the start of a `host restart` that just stopped a healthy host: it neither counts toward nor is
 * refused by the restart cap, which guards against crash loops (a refusal there would leave no host at all).
 */
export async function ensureHost({ allowStart, explicit = true, deliberate = false }: { allowStart: boolean; explicit?: boolean; deliberate?: boolean }): Promise<{ started: boolean; pid: number; stoppedByOwner?: true }> {
  if (explicit) clearStoppedByOwner();
  const live = await pingHost({ timeoutMs: PROBE_TIMEOUT_MS });
  if (live) {
    clearWedged(); // it answers again: a later silence starts a new 2 min wait
    return { started: false, pid: live.pid };
  }
  if (allowStart && isStoppedByOwner()) return { started: false, pid: 0, stoppedByOwner: true };
  // A host that can never bind would be respawned on every call (up to the restart cap), each one dying at once.
  const unbindable = allowStart ? sockPathProblem(hostSockPath()) : null;
  if (unbindable) throw new HostDownError(unbindable);
  ensureHostDir();
  return withFileLock(
    hostEnsureLockPath(),
    async () => {
      const again = await pingHost({ timeoutMs: PROBE_TIMEOUT_MS });
      if (again) {
        clearWedged();
        return { started: false, pid: again.pid };
      }
      // Again: the owner may have stopped the host while this background caller waited for the lock.
      if (allowStart && !explicit && isStoppedByOwner()) return { started: false, pid: 0, stoppedByOwner: true };
      const slow = await cleanStale(allowStart);
      if (slow) return { started: false, pid: slow.pid };
      if (!allowStart) throw new HostDownError(withCause("claude-manager host is not running"));
      if (!deliberate) claimStart();
      const proc = await spawnHost();
      return { started: true, pid: await waitForHost(proc) };
    },
    // A waiter outlasts the holder's worst case: slow probe, stack sample, a wedged host that hears late and hands over
    // for its whole deadline, then a start. About 2 min; the holder of a live lock is never broken, so a caller that
    // gives up earlier (its own deadline, Ctrl-C) neither signals nor starts anything.
    { timeoutMs: HOST_WEDGED_PROBE_MS + WEDGE_SAMPLE_TIMEOUT_MS + HOST_HEAR_MS + HOST_LEAVE_MS + HOST_START_TIMEOUT_MS + 5000 },
  );
}
