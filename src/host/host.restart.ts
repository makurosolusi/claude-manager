import { CliError } from "../cli.error.ts";
import { signalGroup } from "../machine/process.group.ts";
import { pidAlive } from "../storage/file.lock.owner.ts";
import { hostCall, pingHost } from "./host.client.ts";
import { ensureHost, isHostProcess } from "./host.ensure.ts";
import { SHUTDOWN_STOP_TIMEOUT_MS } from "./host.daemon.ts";
import { hostLog, readPid } from "./host.state.ts";

// Stopping a running host process and starting the next one: never two hosts for one state dir at once.

const POLL_MS = 100;
const PROBE_TIMEOUT_MS = 1000;

/** How long a stop waits for the host process to exit: past the host's own 20 s shutdown deadline (SHUTDOWN_STOP_TIMEOUT_MS). */
export const HOST_STOP_WAIT_MS = 25_000;
/**
 * After SIGTERM, how long before SIGKILL: past the host's own shutdown deadline plus the state save, so a host that
 * takes the TERM as its first stop request (a graceful stop) is never cut off mid-flush. A stopping host exits at once.
 */
export const HOST_TERM_GRACE_MS = SHUTDOWN_STOP_TIMEOUT_MS + 5000;
/** How long a SIGKILLed host may take to be gone. */
const HOST_KILL_WAIT_MS = 3000;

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
  /** Still the host (`… host serve`)? Checked before each signal, so a recycled pid is never signalled. */
  isHost: (pid: number) => boolean;
  signal: (pid: number, sig: NodeJS.Signals) => void;
  waitMs: number;
  graceMs: number;
  killWaitMs: number;
}
const REAL_END: EndHostDeps = {
  alive: pidAlive, isHost: (pid) => isHostProcess(pid), signal: (pid, sig) => void signalGroup(pid, sig),
  waitMs: HOST_STOP_WAIT_MS, graceMs: HOST_TERM_GRACE_MS, killWaitMs: HOST_KILL_WAIT_MS,
};

/**
 * Ends host `pid`. `stopping` (it took a `shutdown` request): waits up to `waitMs` for it to exit first. Then SIGTERM,
 * which a stopping host takes as "exit now" (children killed, state saved) and any other host as a graceful stop; then,
 * only after `graceMs` (past its shutdown deadline), SIGKILL (Windows: both are `taskkill /T /F`). Each signal goes only
 * while the pid is still the host. Throws, naming the pid, when even SIGKILL failed. Children a SIGKILL leaves behind
 * are reaped by the next host at boot (`reapOrphans`).
 */
export async function endHost(pid: number, stopping: boolean, d: EndHostDeps = REAL_END): Promise<void> {
  const gone = async (ms: number) => {
    try {
      await waitHostExit(pid, d.alive, ms);
      return true;
    } catch (err) {
      if (err instanceof CliError) return false;
      throw err;
    }
  };
  if (stopping && (await gone(d.waitMs))) return;
  for (const [sig, ms] of [["SIGTERM", d.graceMs], ["SIGKILL", d.killWaitMs]] as const) {
    if (!d.alive(pid)) return;
    if (!d.isHost(pid)) return void hostLog(`host pid ${pid} is no longer the host; not sending ${sig}`);
    hostLog(`host pid ${pid} still running; sending ${sig}`);
    d.signal(pid, sig);
    if (await gone(ms)) return;
  }
  await waitHostExit(pid, d.alive, 0); // throws, naming the pid
}

/** The pid in host.pid when that process is alive and is the host (one that stopped answering, e.g. while stopping). */
function silentHostPid(): number | null {
  const pid = readPid();
  return pid !== null && pidAlive(pid) && isHostProcess(pid) ? pid : null;
}

/**
 * Stops a running host and starts it again, so it runs the live binary and reads the new snapshot (install/update's
 * last step). Managers are suspended and resume on their next message. A host that no longer answers (stopping or wedged)
 * gets SIGTERM as its stop request (`endHost`): a new host never starts next to the old one. Returns the new pid, or null when none ran.
 */
export async function restartHost(end: (pid: number, stopping: boolean) => Promise<void> = endHost): Promise<number | null> {
  const live = await pingHost({ timeoutMs: PROBE_TIMEOUT_MS });
  const pid = live?.pid ?? silentHostPid();
  if (pid === null) return null;
  if (live) await hostCall({ verb: "shutdown", args: {} });
  await end(pid, live !== null);
  return (await ensureHost({ allowStart: true })).pid;
}
