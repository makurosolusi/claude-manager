import { rmSync } from "node:fs";
import pkg from "../../package.json" with { type: "json" };
import { CliError } from "../cli.error.ts";
import { withFileLock } from "../storage/file.lock.ts";
import type { Warning } from "./health.ts";
import { within } from "./chat.lines.ts";
import { PTY_DRAIN_MAX_MS } from "./host.busy.ts";
import { HANDOFF_HOOK_TIMEOUT_MS } from "./host.restart.files.ts";
import { pingHost } from "./host.client.ts";
import { guardHandlers } from "./host.dispatch.ts";
import { trackRealPaths } from "../storage/path.real.ts";
import { ensureHostDir, hostPidPath, hostRealpathPath, hostServeLockPath, hostSockPath } from "./host.paths.ts";
import { serveHost, sockPathProblem, type HostHandlers } from "./host.socket.ts";
import { emptyState, flushState, hostLog, loadState, readPid, removePidIf, writePid } from "./host.state.ts";
import { isHostProcess } from "./host.ensure.ts";
import { pidAlive } from "../storage/file.lock.owner.ts";
import type { ManagerRecord, PingResult } from "./host.types.ts";
import type { BootReport } from "./host.handoff.types.ts";
import { wireManagerHost, type ManagerHostOptions } from "./host.wiring.ts";

export { REAP_INTERVAL_MS, VAULT_COPY_INTERVAL_MS, type ManagerHostOptions } from "./host.wiring.ts";

/** How long a starting daemon probes an existing socket before treating it as dead. */
const PROBE_TIMEOUT_MS = 1000;
/**
 * Deadline of `onShutdown` (stopping every child, in parallel). Past it `onForceStop` kills what is left, the state is
 * saved and the daemon closes. A chat child's own stop escalation (SIGINT 10 s, SIGTERM 5 s, SIGKILL 3 s) ends inside
 * it, and it ends well inside the HOST_STOP_WAIT_MS a `stop` or `restart` waits for the process to exit.
 */
export const SHUTDOWN_STOP_TIMEOUT_MS = 20_000;
/** Deadline of `onHandoff`: the handoff hooks, then a busy terminal manager's quiet-wait (PTY_DRAIN_MAX_MS), plus a margin. */
export const HANDOFF_TIMEOUT_MS = HANDOFF_HOOK_TIMEOUT_MS + PTY_DRAIN_MAX_MS + 10_000;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

export interface DaemonOptions {
  /** Verb handlers. `ping` and `shutdown` are the daemon's own. */
  handlers?: HostHandlers;
  /** Runs on graceful stop before the socket closes: stop children, mark them `suspended` (PLAN/10 §4.1). */
  onShutdown?: () => void | Promise<void>;
  /** Runs instead of `onShutdown` on a restart handoff: leaves every child running for the next host. Its presence makes `ping` say `handoff: 1`. */
  onHandoff?: () => void | Promise<void>;
  /** What this host's boot adopted, for `ping.boot`. */
  boot?: () => BootReport | undefined;
  /** Live managers for `ping` and the default `list`; defaults to the state loaded at boot. */
  managers?: () => ManagerRecord[];
  /** Host-level warnings for `ping`. */
  health?: () => Warning[];
  /** Runs first at shutdown, before the socket closes (so close handlers can tell a shutdown from a hang-up). */
  onStopping?: () => void;
  /** Kills what is still running, without waiting (child process groups): the deadline passed, or a second stop request came. */
  onForceStop?: () => void | Promise<void>;
  /** test-only: replaces SHUTDOWN_STOP_TIMEOUT_MS. */
  shutdownTimeoutMs?: number;
}

export interface DaemonHandle {
  pid: number;
  startedAt: string;
  /** Resolves once the daemon has fully stopped. */
  closed: Promise<void>;
  /** Graceful stop (idempotent); `handoff` leaves the children running for the next host (`onHandoff`). */
  shutdown(why: string, o?: { handoff?: boolean }): Promise<void>;
  /** True once a stop began. */
  stopping(): boolean;
  /** Immediate stop (a second stop request): kills what is left, saves state, removes host.pid. The caller then exits. */
  forceStop(why: string): Promise<void>;
}

/**
 * Runs the host in this process: refuses when a live host answers on the socket, else removes stale socket/pid files,
 * binds the socket, writes host.pid. Check-and-bind happens under `serve.lock`, so two daemons can't both bind.
 * A function `input` runs once the probe passed (so it may take over owned.json and state.json); the socket opens
 * only once it resolved, so no request lands before the host is ready.
 */
export async function runDaemon(input: DaemonOptions | (() => DaemonOptions | Promise<DaemonOptions>) = {}): Promise<DaemonHandle> {
  // Before the wiring starts timers: a host that fails to bind afterwards would stay alive, idle, with nothing listening.
  const unbindable = sockPathProblem(hostSockPath());
  if (unbindable) throw new CliError(unbindable);
  ensureHostDir();
  trackRealPaths(hostRealpathPath()); // only the host does: a CLI or hook process must stay fast
  const startedAt = new Date();
  let boot = emptyState();
  try {
    boot = loadState(); // read only: a running host may own it; the manager host moves a corrupt file aside after the probe
  } catch (err) {
    hostLog(`state file unreadable at start: ${msg(err)}`);
  }
  let opts: DaemonOptions = typeof input === "function" ? {} : input;
  const managers = () => (opts.managers ?? (() => boot.managers))();
  const ping = (): PingResult => {
    const boot = opts.boot?.();
    return {
      pid: process.pid,
      startedAt: startedAt.toISOString(),
      uptimeMs: Date.now() - startedAt.getTime(),
      managers: managers().length,
      version: pkg.version,
      health: opts.health?.() ?? [],
      ...(opts.onHandoff ? { handoff: 1 as const } : {}),
      ...(boot ? { boot } : {}),
    };
  };

  let resolveClosed!: () => void;
  const closed = new Promise<void>((r) => (resolveClosed = r));
  void closed.then(() => trackRealPaths(null));
  let stopping: Promise<void> | null = null;
  let server: ReturnType<typeof serveHost> | undefined;

  /** One shutdown step: a failure is logged and the next step still runs. */
  const step = async (what: string, fn: () => unknown) => {
    try {
      await fn();
    } catch (err) {
      hostLog(`shutdown: ${what} failed: ${msg(err)}`);
    }
  };
  // The listener goes first, so no new request lands while the children stop; closed always resolves.
  const shutdown = (why: string, o: { handoff?: boolean } = {}) =>
    (stopping ??= (async () => {
      try {
        const handoff = o.handoff === true && opts.onHandoff !== undefined;
        hostLog(`stopping: ${why}${handoff ? " (handoff: children keep running)" : ""}`);
        await step("marking the host as stopping", () => opts.onStopping?.());
        await step("closing the socket", () => server?.stop());
        // A handoff that runs late is logged, never escalated to a kill: the next host cuts and resumes what was not handed off.
        if (handoff) await step("handing managers off", async () => {
          const ms = opts.shutdownTimeoutMs ?? HANDOFF_TIMEOUT_MS;
          if ((await within(Promise.resolve(opts.onHandoff?.()), ms)) === "timeout") throw new Error(`not done after ${ms} ms; exiting without signalling any child`);
        });
        else await step("stopping managers", async () => {
          const ms = opts.shutdownTimeoutMs ?? SHUTDOWN_STOP_TIMEOUT_MS;
          if ((await within(Promise.resolve(opts.onShutdown?.()), ms)) !== "timeout") return;
          await opts.onForceStop?.();
          throw new Error(`not done after ${ms} ms; killed what was left; saving state anyway`);
        });
        await step("saving state", flushState);
        await step("removing host.pid", () => removePidIf(process.pid));
        hostLog("stopped");
      } finally {
        resolveClosed();
      }
    })());

  const forceStop = async (why: string) => {
    hostLog(`stopping now: ${why}`);
    await step("killing what is left", () => opts.onForceStop?.());
    await step("saving state", flushState);
    await step("removing host.pid", () => removePidIf(process.pid));
    hostLog("stopped (forced)");
  };

  await withFileLock(hostServeLockPath(), async () => {
    const live = await pingHost({ timeoutMs: PROBE_TIMEOUT_MS });
    if (live) throw new CliError(`claude-manager host is already running (pid ${live.pid})`, 1, "conflict");
    // A stopping host closed its socket first but runs (and owns its children) until it exits: one host per state dir.
    const prev = readPid();
    if (prev !== null && prev !== process.pid && pidAlive(prev) && isHostProcess(prev)) {
      throw new CliError(`claude-manager host pid ${prev} is still running (stopping or not answering); not starting a second one`, 1, "conflict");
    }
    rmSync(hostPidPath(), { force: true });
    if (typeof input === "function") opts = await input();
    const handlers: HostHandlers = {
      ...guardHandlers({ list: () => ({ managers: managers() }), ...opts.handlers }, () => stopping !== null),
      ping,
      shutdown: (args: { handoff?: boolean }) => {
        // Reply first; the stop runs after the reply is written.
        const handoff = args?.handoff === true;
        setTimeout(() => shutdown(handoff ? "restart requested" : "stop requested", { handoff }).catch((err: unknown) => hostLog(`shutdown failed: ${msg(err)}`)), 0);
        return { stopping: true };
      },
    };
    server = serveHost({ handlers, path: hostSockPath(), log: hostLog });
    await server.ready; // a Windows pipe reports a name already in use here, not by throwing
    writePid(process.pid);
  });
  hostLog(`started pid ${process.pid} (v${pkg.version})`);
  return { pid: process.pid, startedAt: startedAt.toISOString(), closed, shutdown, stopping: () => stopping !== null, forceStop };
}

/**
 * `host serve`: the daemon with the manager registry, subscriber fan-out, notifications, crash recovery, vault copies,
 * idle reaping and policy requests (PLAN/10 §4, §5.4, §7.2, §7.3, §8, §10.4). Wiring lives in host.wiring.ts.
 */
export function startManagerHost(o: ManagerHostOptions = {}): Promise<DaemonHandle> {
  return runDaemon(() => wireManagerHost(o));
}
