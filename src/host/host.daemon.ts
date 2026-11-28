import { rmSync } from "node:fs";
import pkg from "../../package.json" with { type: "json" };
import { CliError } from "../cli.error.ts";
import { withFileLock } from "../storage/file.lock.ts";
import { pingHost } from "./host.client.ts";
import { ensureHostDir, hostPidPath, hostServeLockPath, hostSockPath } from "./host.paths.ts";
import { serveHost, type HostHandlers } from "./host.socket.ts";
import { flushState, hostLog, loadState, removePidIf, writePid } from "./host.state.ts";
import type { ManagerRecord, PingResult } from "./host.types.ts";

/** How long a starting daemon probes an existing socket before treating it as dead. */
const PROBE_TIMEOUT_MS = 1000;

export interface DaemonOptions {
  /** Verb handlers (a later wave injects the manager registry). `ping` and `shutdown` are the daemon's own. */
  handlers?: HostHandlers;
  /** Runs on graceful stop before the socket closes: stop children, mark them `suspended` (PLAN/10 §4.1). */
  onShutdown?: () => void | Promise<void>;
  /** Live managers for `ping` and the default `list`; defaults to the state loaded at boot. */
  managers?: () => ManagerRecord[];
}

export interface DaemonHandle {
  pid: number;
  startedAt: string;
  /** Resolves once the daemon has fully stopped. */
  closed: Promise<void>;
  /** Graceful stop (idempotent). */
  shutdown(why: string): Promise<void>;
}

/**
 * Runs the host in this process: refuses when a live host answers on the socket, else removes stale socket/pid files,
 * binds the socket, writes host.pid. Check-and-bind happens under `serve.lock`, so two daemons can't both bind.
 */
export async function runDaemon(opts: DaemonOptions = {}): Promise<DaemonHandle> {
  ensureHostDir();
  const startedAt = new Date();
  const boot = loadState();
  const managers = opts.managers ?? (() => boot.managers);
  const ping = (): PingResult => ({
    pid: process.pid,
    startedAt: startedAt.toISOString(),
    uptimeMs: Date.now() - startedAt.getTime(),
    managers: managers().length,
    version: pkg.version,
  });

  let resolveClosed!: () => void;
  const closed = new Promise<void>((r) => (resolveClosed = r));
  let stopping: Promise<void> | null = null;
  let server: ReturnType<typeof serveHost> | undefined;

  const shutdown = (why: string) =>
    (stopping ??= (async () => {
      hostLog(`stopping: ${why}`);
      try {
        await opts.onShutdown?.();
      } finally {
        flushState();
        server?.stop();
        removePidIf(process.pid);
        hostLog("stopped");
        resolveClosed();
      }
    })());

  const handlers: HostHandlers = {
    list: () => ({ managers: managers() }),
    ...opts.handlers,
    ping,
    shutdown: () => {
      // Reply first; the stop runs after the reply is written.
      setTimeout(() => shutdown("stop requested").catch((err: unknown) => hostLog(`shutdown failed: ${(err as Error).message}`)), 0);
      return { stopping: true };
    },
  };

  await withFileLock(hostServeLockPath(), async () => {
    const live = await pingHost({ timeoutMs: PROBE_TIMEOUT_MS });
    if (live) throw new CliError(`claude-manager host is already running (pid ${live.pid})`, 1, "conflict");
    rmSync(hostPidPath(), { force: true });
    server = serveHost({ handlers, path: hostSockPath(), log: hostLog });
    writePid(process.pid);
  });
  hostLog(`started pid ${process.pid} (v${pkg.version})`);
  return { pid: process.pid, startedAt: startedAt.toISOString(), closed, shutdown };
}
