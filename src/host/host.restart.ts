import { closeSync, openSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../cli.error.ts";
import { signalGroup } from "../machine/process.group.ts";
import { hookCommand } from "../policy/policy.hook.ts";
import { pidAlive } from "../storage/file.lock.owner.ts";
import { hostCall, pingHost } from "./host.client.ts";
import { ensureHost, isHostProcess } from "./host.ensure.ts";
import { HANDOFF_TIMEOUT_MS, SHUTDOWN_STOP_TIMEOUT_MS } from "./host.daemon.ts";
import type { BootReport, RestartReport } from "./host.handoff.types.ts";
import { HOST_SESSION_ENV } from "./host.owned.ts";
import { ensureHostDir } from "./host.paths.ts";
import { clearHandoffSummary, clearRestarting, markRestarting, takeHandoffSummary } from "./host.restart.files.ts";
import { hostLog, readPid } from "./host.state.ts";
import type { ManagerRecord, PingResult } from "./host.types.ts";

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

/** How long a handing-off host may take to exit before it gets SIGTERM: past its own handoff deadline. */
export const HANDOFF_EXIT_WAIT_MS = HANDOFF_TIMEOUT_MS + 5000;
/** After the new host answers, how long to wait for its boot report (the adoption of the old host's children). */
export const BOOT_REPORT_WAIT_MS = 10_000;
/** How long a caller inside a host chat waits for its detached restart helper. */
export const RESTART_HELPER_WAIT_MS = HANDOFF_EXIT_WAIT_MS + HOST_TERM_GRACE_MS + 30_000;

/** A finished host restart: the new pid and what happened to the children. */
export interface RestartOutcome { pid: number; report: RestartReport }
/** `host restart` as a whole: the host, then the dashboard service. */
export interface EngineRestart extends RestartOutcome { serviceRestarted: boolean }

/** What `restartHostReport` needs of the system; tests pass fakes. */
export interface RestartHostDeps {
  ping: () => Promise<PingResult | null>;
  call: typeof hostCall;
  /** Ends the old host (`endHost`), waiting up to `waitMs` for a host that took the shutdown request. */
  end: (pid: number, stopping: boolean, waitMs: number) => Promise<void>;
  start: () => Promise<{ pid: number }>;
  silentPid: () => number | null;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}
const REAL_RESTART: RestartHostDeps = {
  ping: () => pingHost({ timeoutMs: PROBE_TIMEOUT_MS }), call: hostCall,
  end: (pid, stopping, waitMs) => endHost(pid, stopping, { ...REAL_END, waitMs }),
  start: () => ensureHost({ allowStart: true }), silentPid: silentHostPid, now: Date.now, sleep: (ms) => Bun.sleep(ms),
};

/** The new host's boot report, once its adoption settled; undefined past BOOT_REPORT_WAIT_MS. */
async function bootReport(d: RestartHostDeps): Promise<BootReport | undefined> {
  for (const end = d.now() + BOOT_REPORT_WAIT_MS; ; await d.sleep(POLL_MS)) {
    const boot = (await d.ping())?.boot;
    if (boot || d.now() >= end) return boot;
  }
}

/**
 * The report: kept = adopted live, resumed = resumed by the new host, cut = stopped mid-work. Work lost counts the cut
 * children, what the new host measured as lost (unechoed sends, unpublished lines), and handed-off children it neither
 * adopted nor resumed. Without the old host's summary (an old host, or a handoff past its deadline) every child it ran counts as cut.
 */
export function buildReport(ms: number, running: number, handoff: { handedOff: string[]; cut: string[] } | null, boot: BootReport | undefined, oneTimeCut: boolean): RestartReport {
  const reattached = boot?.reattached ?? 0, resumed = boot?.resumed ?? 0;
  const cut = handoff ? handoff.cut.length : running;
  const missing = handoff ? Math.max(0, handoff.handedOff.length - reattached - resumed) : 0;
  return { ms, reattached, resumed, cut, workLost: cut + missing + (boot?.lost ?? 0), ...(oneTimeCut ? { oneTimeCut } : {}) };
}

/**
 * Restarts the host so it runs the live binary (`host restart`, install/update's last step). A host that speaks the
 * handoff protocol (`ping.handoff`) leaves its chat children running and the new one adopts them; an older host stops
 * them (a one-time cut, so the first upgrade still works). While it runs, the `restarting` marker lets MCP tools and
 * hooks retry instead of failing. A host that no longer answers gets SIGTERM (`endHost`): never two hosts at once.
 * Returns null when no host ran.
 */
export async function restartHostReport(d: RestartHostDeps = REAL_RESTART): Promise<RestartOutcome | null> {
  const t0 = d.now();
  const live = await d.ping();
  const pid = live?.pid ?? d.silentPid();
  if (pid === null) return null;
  const handoff = live?.handoff === 1;
  ensureHostDir();
  markRestarting();
  try {
    clearHandoffSummary();
    const running = live ? (await d.call<{ managers: ManagerRecord[] }>({ verb: "list", args: {} })).managers.filter((m) => m.pid !== null).length : 0;
    if (live) await d.call({ verb: "shutdown", args: handoff ? { handoff: true } : {} });
    await d.end(pid, live !== null, handoff ? HANDOFF_EXIT_WAIT_MS : HOST_STOP_WAIT_MS);
    const next = await d.start();
    const ms = d.now() - t0;
    const summary = handoff ? takeHandoffSummary() : null;
    return { pid: next.pid, report: buildReport(ms, running, summary, await bootReport(d), !handoff && running > 0) };
  } finally {
    clearRestarting();
  }
}

/** `restartHostReport`'s new pid, or null when no host ran (the dashboard's restart). */
export async function restartHost(): Promise<number | null> {
  return (await restartHostReport())?.pid ?? null;
}

/** "Restarted in 2.4 s · 5 kept running · 1 resumed · work lost 0". */
export function restartLine(r: RestartReport): string {
  const line = `Restarted in ${(r.ms / 1000).toFixed(1)} s · ${r.reattached} kept running · ${r.resumed} resumed · work lost ${r.workLost}`;
  return r.oneTimeCut ? `${line} (one-time cut: the old host could not hand its chats over)` : line;
}

/**
 * `host restart` from inside a chat the host runs: a detached helper (its own session, without the chat's marker) does
 * the restart, so a terminal chat cut after its quiet-wait can't kill the process doing it. Waits for its JSON answer.
 */
export async function restartViaHelper(env: NodeJS.ProcessEnv = process.env, waitMs = RESTART_HELPER_WAIT_MS): Promise<EngineRestart> {
  const dir = ensureHostDir();
  const out = join(dir, `restart-helper-${process.pid}.out`), err = join(dir, `restart-helper-${process.pid}.err`);
  const { command, args } = hookCommand(process.execPath, false, ["host", "restart", "--json"]);
  const { [HOST_SESSION_ENV]: _chat, ...rest } = env;
  const [o, e] = [openSync(out, "w", 0o600), openSync(err, "w", 0o600)];
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn([command, ...args], { detached: true, stdin: "ignore", stdout: o, stderr: e, env: rest });
  } finally {
    closeSync(o);
    closeSync(e);
  }
  hostLog(`restart: running from helper pid ${proc.pid} (asked from inside a host chat)`);
  const code = await Promise.race([proc.exited, Bun.sleep(waitMs).then(() => "timeout" as const)]);
  try {
    if (code === "timeout") throw new CliError(`host restart: the helper (pid ${proc.pid}) is still running after ${waitMs / 1000} s; check claude-manager host status`, 1, "conflict");
    const text = readFileSync(out, "utf8").trim().split("\n").at(-1) ?? "";
    if (code !== 0 || !text) throw new CliError(`host restart: the helper (pid ${proc.pid}) failed (exit ${code}): ${readFileSync(err, "utf8").trim().slice(-500)}`);
    return JSON.parse(text) as EngineRestart;
  } finally {
    if (code !== "timeout") for (const f of [out, err]) rmSync(f, { force: true });
  }
}
