import { CliError } from "../cli.error.ts";
import { signalGroup } from "../machine/process.group.ts";
import { pidAlive } from "../storage/file.lock.owner.ts";
import { hostCall, pingHost } from "./host.client.ts";
import { ensureHost, isHostProcess } from "./host.ensure.ts";
import { hostLog, readPid } from "./host.state.ts";

// Stopping a running host process and starting the next one: never two hosts for one state dir at once.

const POLL_MS = 100;
const PROBE_TIMEOUT_MS = 1000;

/** How long a stop waits for the host process to exit: past the host's own 20 s shutdown deadline (SHUTDOWN_STOP_TIMEOUT_MS). */
export const HOST_STOP_WAIT_MS = 25_000;
/** After SIGTERM (a stopping host exits at once on it), how long before SIGKILL, and how long SIGKILL may take. */
export const HOST_TERM_GRACE_MS = 3000;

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

/** What `endHost` needs of the system; tests pass fakes or short waits. */
export interface EndHostDeps {
  alive: (pid: number) => boolean;
  signal: (pid: number, sig: NodeJS.Signals) => void;
  waitMs: number;
  graceMs: number;
}
const REAL_END: EndHostDeps = { alive: pidAlive, signal: (pid, sig) => void signalGroup(pid, sig), waitMs: HOST_STOP_WAIT_MS, graceMs: HOST_TERM_GRACE_MS };

/**
 * Waits up to `waitMs` for host `pid` to exit, then ends it: SIGTERM (a stopping host takes it as "exit now": children
 * killed, state saved), then SIGKILL (Windows: both are `taskkill /T /F`). Throws, naming the pid, only when even that failed.
 * Children a SIGKILL leaves behind are reaped by the next host at boot (`reapOrphans`).
 */
export async function endHost(pid: number, d: EndHostDeps = REAL_END): Promise<void> {
  try {
    return await waitHostExit(pid, d.alive, d.waitMs);
  } catch (err) {
    if (!(err instanceof CliError)) throw err;
  }
  for (const sig of ["SIGTERM", "SIGKILL"] as const) {
    hostLog(`host pid ${pid} still running; sending ${sig}`);
    d.signal(pid, sig);
    try {
      return await waitHostExit(pid, d.alive, d.graceMs);
    } catch (err) {
      if (!(err instanceof CliError) || sig === "SIGKILL") throw err;
    }
  }
}

/** The pid in host.pid when that process is alive and is the host (one that stopped answering, e.g. while stopping). */
function silentHostPid(): number | null {
  const pid = readPid();
  return pid !== null && pidAlive(pid) && isHostProcess(pid) ? pid : null;
}

/**
 * Stops a running host and starts it again, so it runs the live binary and reads the new snapshot (install/update's
 * last step). Managers are suspended and resume on their next message. A host that no longer answers (still stopping)
 * is waited for, then ended (`endHost`): a new host never starts next to the old one. Returns the new pid, or null when none ran.
 */
export async function restartHost(end: (pid: number) => Promise<void> = endHost): Promise<number | null> {
  const live = await pingHost({ timeoutMs: PROBE_TIMEOUT_MS });
  const pid = live?.pid ?? silentHostPid();
  if (pid === null) return null;
  if (live) await hostCall({ verb: "shutdown", args: {} });
  await end(pid);
  return (await ensureHost({ allowStart: true })).pid;
}
