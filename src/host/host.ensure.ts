import { closeSync, existsSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../cli.error.ts";
import { autopilotOn, recordAutopilot } from "../policy/autopilot.record.ts";
import { canApplyHook, DEV_POLICY_ENV, hookCommand } from "../policy/policy.hook.ts";
import { launchHidden } from "../machine/launch.win.ts";
import { winProcess, type WinProcRun } from "../machine/process.list.win.ts";
import { withFileLock } from "../storage/file.lock.ts";
import { pidAlive } from "../storage/file.lock.owner.ts";
import { hostCall, HostDownError, pingHost } from "./host.client.ts";
import { sockPathProblem } from "./host.socket.ts";
import type { PingResult } from "./host.types.ts";
import { ensureHostDir, hostDir, hostEnsureLockPath, hostLogPath, hostPidPath, hostSockPath, hostStoppedPath } from "./host.paths.ts";
import { hostLog, loadState, logTail, readPid, readStarts, writeStarts } from "./host.state.ts";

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

/**
 * True when `pid` runs `… host serve` (guards against a recycled pid in a stale host.pid). On Windows a failed process
 * listing, or a live pid whose command line Windows does not show, answers true: a live host's pid and socket files must
 * never be deleted on a guess. The listing is fresh: an older one may predate the host.
 */
export function isHostProcess(pid: number, platform: string = process.platform, run?: WinProcRun): boolean {
  if (platform === "win32") {
    try {
      const p = winProcess(pid, { fresh: true, run });
      return p !== null && (!p.command || p.command.includes(SERVE_ARGS.join(" ")));
    } catch (err) {
      hostLog(`host pid ${pid}: could not read its command line, treating it as the host: ${err instanceof Error ? err.message : String(err)}`);
      return true;
    }
  }
  const out = Bun.spawnSync(["ps", "-o", "command=", "-p", String(pid)], { stdout: "pipe", stderr: "ignore" });
  return new TextDecoder().decode(out.stdout).includes(SERVE_ARGS.join(" "));
}

function withCause(text: string): string {
  const tail = logTail();
  return tail ? `${text}: ${tail}` : text;
}

/** A live host process that has not answered for this long is wedged: autopilot stops it so ensure can respawn it. */
export const HOST_WEDGED_MS = 120_000;
/** Last, patient ping before a wedged host is stopped: a slow but alive host answers within this and is kept. */
export const HOST_WEDGED_PROBE_MS = 8000;
const HOST_STOP_GRACE_MS = 10_000;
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

/** What `stopWedgedHost` needs of the system; tests pass fakes. */
export interface WedgeDeps {
  /** Parent pid and command line of `pid`, or null when it is gone. */
  ps: (pid: number) => { ppid: number; command: string } | null;
  kill: (pid: number, signal: NodeJS.Signals) => void;
  alive: (pid: number) => boolean;
}

function psInfo(pid: number): { ppid: number; command: string } | null {
  if (process.platform === "win32") {
    try {
      return winProcess(pid);
    } catch (err) {
      hostLog(`wedged host: pid ${pid} not verified, left alone: ${err instanceof Error ? err.message : String(err)}`);
      return null; // unverified: never signalled
    }
  }
  const out = Bun.spawnSync(["ps", "-o", "ppid=,command=", "-p", String(pid)], { stdout: "pipe", stderr: "ignore" });
  const m = /^\s*(\d+)\s+(.*)$/.exec(new TextDecoder().decode(out.stdout).trim());
  return m ? { ppid: Number(m[1]), command: m[2]! } : null;
}

const REAL_WEDGE: WedgeDeps = { ps: psInfo, kill: (pid, sig) => process.kill(pid, sig), alive: pidAlive };

/**
 * Stops a wedged host (Unix): first the manager children state.json lists, each only after `ps` shows it is the host's
 * own child running that session (a recycled pid is never signalled), then the host (SIGTERM, SIGKILL after a grace).
 * Runs under the ensure lock, so a second ensure caller can't spawn a host while this one stops it. Returns the children signalled.
 */
export async function stopWedgedHost(hostPid: number, d: WedgeDeps = REAL_WEDGE): Promise<number[]> {
  let managers: { id: string; pid: number | null }[] = [];
  try {
    managers = loadState().managers;
  } catch (err) {
    hostLog(`wedged host ${hostPid}: state.json unreadable, stopping the host only: ${err instanceof Error ? err.message : String(err)}`);
  }
  const ours = managers.filter((m) => {
    if (typeof m.pid !== "number" || m.pid <= 1) return false;
    const info = d.ps(m.pid);
    return info !== null && info.ppid === hostPid && info.command.includes(m.id);
  }).map((m) => m.pid!);
  const signal = (pid: number, sig: NodeJS.Signals) => {
    try {
      d.kill(pid, sig);
    } catch (err) {
      hostLog(`wedged host ${hostPid}: ${sig} to pid ${pid} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  for (const pid of ours) signal(pid, "SIGTERM");
  signal(hostPid, "SIGTERM");
  for (const deadline = Date.now() + HOST_STOP_GRACE_MS; d.alive(hostPid) && Date.now() < deadline;) await Bun.sleep(POLL_MS);
  if (d.alive(hostPid)) signal(hostPid, "SIGKILL");
  const detail = `stopped host pid ${hostPid}, unanswered for ${HOST_WEDGED_MS / 1000} s, and ${ours.length} manager child${ours.length === 1 ? "" : "ren"}; restarting it`;
  hostLog(`autopilot: ${detail}`);
  await recordAutopilot("recovered", null, detail);
  return ours;
}

/**
 * Nobody answers on the socket: remove host.pid/host.sock left by a dead host. A live host process that doesn't answer
 * is reported; with `allowStart` and autopilot on, once it stayed silent for HOST_WEDGED_MS (two sightings) and misses
 * one last HOST_WEDGED_PROBE_MS ping, it is stopped and respawned. Returns the ping when that last probe answered.
 */
async function cleanStale(allowStart: boolean): Promise<PingResult | null> {
  const pid = readPid();
  if (pid !== null && pidAlive(pid) && isHostProcess(pid)) {
    if (!wedgedLongEnough(pid) || !allowStart || !autopilotOn()) {
      throw new HostDownError(`claude-manager host pid ${pid} is running but not answering on ${hostSockPath()}; stop it with: kill ${pid}`);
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
  rmSync(hostSockPath(), { force: true });
  clearWedged();
  return null;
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

/** How long a stop waits for the host process to exit: the socket closes first, children then get ≤ 10 s each (PLAN/10 §4.1). */
export const HOST_STOP_WAIT_MS = 25_000;

/** Waits until `pid` is gone; throws a 409 CliError naming the pid after `timeoutMs`. */
export async function waitHostExit(pid: number, isAlive: (pid: number) => boolean = pidAlive, timeoutMs = HOST_STOP_WAIT_MS): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (isAlive(pid)) {
    if (Date.now() > deadline) {
      throw new CliError(`host pid ${pid} is still stopping after ${timeoutMs / 1000} s; managers may still be suspending. Check \`claude-manager host status\`, or run \`kill ${pid}\` if it is stuck.`, 1, "conflict");
    }
    await Bun.sleep(POLL_MS);
  }
}

/**
 * Stops a running host and starts it again, so it runs the live binary and reads the new snapshot (install/update's
 * last step). Managers are suspended and resume on their next message. Returns the new pid, or null when none ran.
 */
export async function restartHost(): Promise<number | null> {
  const live = await pingHost({ timeoutMs: PROBE_TIMEOUT_MS });
  if (!live) return null;
  await hostCall({ verb: "shutdown", args: {} });
  await waitHostExit(live.pid);
  return (await ensureHost({ allowStart: true })).pid;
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
 */
export async function ensureHost({ allowStart, explicit = true }: { allowStart: boolean; explicit?: boolean }): Promise<{ started: boolean; pid: number; stoppedByOwner?: true }> {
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
      const slow = await cleanStale(allowStart);
      if (slow) return { started: false, pid: slow.pid };
      if (!allowStart) throw new HostDownError(withCause("claude-manager host is not running"));
      claimStart();
      const proc = await spawnHost();
      return { started: true, pid: await waitForHost(proc) };
    },
    // A waiter outlasts the holder's worst case: slow probe, wedged-host stop, then a start.
    { timeoutMs: HOST_WEDGED_PROBE_MS + HOST_STOP_GRACE_MS + HOST_START_TIMEOUT_MS + 5000 },
  );
}
