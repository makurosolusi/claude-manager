import { closeSync, existsSync, openSync, rmSync, writeFileSync } from "node:fs";
import { CliError } from "../cli.error.ts";
import { canApplyHook, DEV_POLICY_ENV, hookCommand } from "../policy/policy.hook.ts";
import { withFileLock } from "../storage/file.lock.ts";
import { pidAlive } from "../storage/file.lock.owner.ts";
import { hostCall, HostDownError, pingHost } from "./host.client.ts";
import { ensureHostDir, hostDir, hostEnsureLockPath, hostLogPath, hostPidPath, hostSockPath, hostStoppedPath } from "./host.paths.ts";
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

/** True when `pid` runs `… host serve` (guards against a recycled pid in a stale host.pid). */
function isHostProcess(pid: number): boolean {
  const out = Bun.spawnSync(["ps", "-o", "command=", "-p", String(pid)], { stdout: "pipe", stderr: "ignore" });
  return new TextDecoder().decode(out.stdout).includes(SERVE_ARGS.join(" "));
}

function withCause(text: string): string {
  const tail = logTail();
  return tail ? `${text}: ${tail}` : text;
}

/** Nobody answers on the socket: remove host.pid/host.sock left by a dead host. A live host process that doesn't answer is reported, never killed. */
function cleanStale(): void {
  const pid = readPid();
  if (pid !== null && pidAlive(pid) && isHostProcess(pid)) {
    // ponytail: a wedged host is left for the owner to kill; auto-kill it once crash recovery (§7.3) can take over its children.
    throw new HostDownError(`claude-manager host pid ${pid} is running but not answering on ${hostSockPath()}; stop it with: kill ${pid}`);
  }
  if (pid !== null) hostLog(`removed stale host.pid (pid ${pid} is gone)`);
  rmSync(hostPidPath(), { force: true });
  rmSync(hostSockPath(), { force: true });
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

/**
 * Spawns the daemon detached (own session, survives the caller), stdout/stderr appended to host.log. The fd is O_APPEND,
 * so it stays valid across rotation: `hostLog` rotates by copy + truncate in place, never by rename.
 */
function spawnHost(): Bun.Subprocess {
  const argv = hostSpawnArgv();
  const fd = openSync(hostLogPath(), "a", 0o600);
  try {
    const proc = Bun.spawn(argv, { cwd: hostDir(), detached: true, stdin: "ignore", stdout: fd, stderr: fd, env: process.env });
    proc.unref();
    return proc;
  } finally {
    closeSync(fd);
  }
}

async function waitForHost(proc: Bun.Subprocess): Promise<number> {
  const deadline = Date.now() + HOST_START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const live = await pingHost({ timeoutMs: PROBE_TIMEOUT_MS });
    if (live) return live.pid;
    if (proc.exitCode !== null || proc.signalCode !== null) {
      throw new HostDownError(withCause(`claude-manager host exited during start (${proc.signalCode ?? `code ${proc.exitCode}`})`));
    }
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
  if (live) return { started: false, pid: live.pid };
  if (allowStart && isStoppedByOwner()) return { started: false, pid: 0, stoppedByOwner: true };
  ensureHostDir();
  return withFileLock(
    hostEnsureLockPath(),
    async () => {
      const again = await pingHost({ timeoutMs: PROBE_TIMEOUT_MS });
      if (again) return { started: false, pid: again.pid };
      cleanStale();
      if (!allowStart) throw new HostDownError(withCause("claude-manager host is not running"));
      claimStart();
      const proc = spawnHost();
      return { started: true, pid: await waitForHost(proc) };
    },
    { timeoutMs: HOST_START_TIMEOUT_MS + 5000 },
  );
}
