import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { hostCall, pingHost } from "../host/host.client.ts";
import { startManagerHost } from "../host/host.daemon.ts";
import { ensureHost, markStoppedByOwner } from "../host/host.ensure.ts";
import { HOST_STOP_WAIT_MS, restartHostReport, restartLine, restartViaHelper, stopLeftChildren, waitHostExit, type EngineRestart, type RestartOutcome } from "../host/host.restart.ts";
import { restartDashboardOrDefer } from "../server/dashboard.update.ts";
import { deferredDashboardLine } from "./install.command.ts";
import { pidAlive } from "../storage/file.lock.owner.ts";
import { hostLog } from "../host/host.state.ts";
import { HOST_SESSION_ENV } from "../host/host.owned.ts";
import { installProblemLog } from "../work/work.problems.ts";
import type { Command } from "./command.types.ts";

const USAGE = `Usage: claude-manager host <subcommand>

  host start [--json]    Start the background host that owns manager sessions (no-op when running)
  host stop [--json]     Suspend every manager and stop the host (with no host running, stops the chats a restart left running)
  host status [--json]   pid, uptime and manager count, or "host not running"
  host restart [--json]  Restart the host at once and the dashboard service. Chats keep running and the new host adopts
                         them; a terminal chat gets up to 60 s to go quiet, then is cut and resumed with a note.
                         --force and --when-idle are still accepted and do nothing
  host serve             Run the host in the foreground (what start runs detached)`;

/** Liveness probe and wait limit of `stop`; tests replace them (an in-process host shares the test's pid). */
export const stopWait = { isAlive: pidAlive, timeoutMs: HOST_STOP_WAIT_MS };

const jsonFlag = (args: string[]) =>
  parseArgs({ args, options: { json: { type: "boolean", default: false } }, allowPositionals: false }).values.json as boolean;

/** `3h 4m`, `5m 2s`, `9s`. */
export function formatUptime(ms: number): string {
  const s = Math.floor(ms / 1000);
  const [h, m] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60)];
  return h ? `${h}h ${m}m` : m ? `${m}m ${s % 60}s` : `${s}s`;
}

const out = (json: boolean, data: unknown, text: string) => console.log(json ? JSON.stringify(data) : text);

async function start(json: boolean): Promise<number> {
  const r = await ensureHost({ allowStart: true, explicit: true });
  out(json, r, r.started ? `host started (pid ${r.pid})` : `host already running (pid ${r.pid})`);
  return 0;
}

/** Stops the running host (managers suspended) and waits for its pid to exit: that pid, or null when no host answers. Also used by `uninstall`. */
export async function stopRunningHost(): Promise<number | null> {
  const live = await pingHost();
  if (!live) return null;
  // Before the shutdown ask: the dashboard tick must see an owner stop, not a crash, and leave the host down.
  markStoppedByOwner();
  await hostCall({ verb: "shutdown", args: {} });
  await waitHostExit(live.pid, stopWait.isAlive, stopWait.timeoutMs);
  return live.pid;
}

async function stop(json: boolean): Promise<number> {
  markStoppedByOwner(); // even with no host running: a later dashboard tick must not start one
  const pid = await stopRunningHost();
  if (pid === null) {
    // A restart whose new host never came up leaves its chats running unsupervised: stop them too.
    const killed = await stopDeps.reapLeft();
    const tail = killed.length ? `; stopped ${killed.length} chat${killed.length === 1 ? "" : "s"} left running` : "";
    return out(json, { stopped: false, running: false, killed }, `host not running${tail}`), 0;
  }
  out(json, { stopped: true, pid }, `host stopped (pid ${pid}); managers suspended`);
  return 0;
}

/** What `host stop` with no host running stops: chat children a handoff left, proven ours (stopLeftChildren). Tests replace it. */
export const stopDeps = { reapLeft: (): Promise<string[]> => stopLeftChildren() };

/** What `host restart` runs; tests replace it. */
export const restartDeps: {
  restartHost: () => Promise<RestartOutcome | null>; startHost: () => Promise<{ pid: number }>;
  restartDashboard: (hostLine: string) => Promise<{ serviceRestarted: boolean; openShells: number | null }>;
  viaHelper: () => Promise<EngineRestart>;
} = {
  restartHost: () => restartHostReport(undefined, performance.timeOrigin), // "Restarted in" counts from this CLI's own start
  startHost: () => ensureHost({ allowStart: true, explicit: true }),
  restartDashboard: (hostLine) => restartDashboardOrDefer(hostLine),
  viaHelper: () => restartViaHelper(),
};

const EMPTY_REPORT = { ms: 0, reattached: 0, resumed: 0, cut: 0, workLost: 0 };

/**
 * Restarts the engine the way `install`/`update` do (install.command.ts goLive): the host (chats keep running), then the
 * dashboard when it runs as the service, unless terminals are open in it (restartDashboardOrDefer: it offers the restart). A host that was down is started. A dashboard started by hand keeps running; it
 * reconnects to the new host. Asked from inside a host chat, a detached helper runs it (restartViaHelper).
 */
export async function restartEngine(d = restartDeps, env: NodeJS.ProcessEnv = process.env): Promise<EngineRestart> {
  if (env[HOST_SESSION_ENV]) return d.viaHelper();
  const r = (await d.restartHost()) ?? { pid: (await d.startHost()).pid, report: EMPTY_REPORT };
  return { ...r, ...(await d.restartDashboard(restartLine(r.report))) };
}

/** Said once when `--force` or `--when-idle` is passed: they no longer change anything. */
export const NO_OP_FLAGS_NOTE = "note: --force and --when-idle are no longer needed; a restart keeps chats running";

async function restart(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { json: { type: "boolean", default: false }, force: { type: "boolean", default: false }, "when-idle": { type: "boolean", default: false } }, allowPositionals: false });
  const json = values.json as boolean;
  if (values.force || values["when-idle"]) console.error(NO_OP_FLAGS_NOTE);
  const r = await restartEngine();
  const dash = r.openShells !== 0 ? `\n${deferredDashboardLine(r.openShells)}` : r.serviceRestarted ? "; dashboard service restarted" : "";
  out(json, { restarted: true, ...r }, `${restartLine(r.report)} (pid ${r.pid})${dash}`);
  return 0;
}

async function status(json: boolean): Promise<number> {
  const live = await pingHost();
  if (!live) return out(json, { running: false }, "host not running"), 0;
  const n = live.managers;
  out(json, { running: true, ...live }, `host running · pid ${live.pid} · up ${formatUptime(live.uptimeMs)} · ${n} manager${n === 1 ? "" : "s"}`);
  return 0;
}

/** Uncaught exceptions within FATAL_WINDOW_MS that make the host give up (graceful shutdown, exit 1). */
export const FATAL_EXCEPTIONS = 5;
export const FATAL_WINDOW_MS = 60_000;

const describe = (err: unknown) => {
  if (!(err instanceof Error)) return String(err);
  const frame = err.stack?.split("\n")[1]?.trim();
  return frame ? `${err.message} (${frame})` : err.message;
};

/**
 * Process-level guards of `host serve`. Policy: the host owns every manager child, so one stray error must not take
 * them all down. An unhandled rejection is logged and the host keeps running (a fire-and-forget side job failed). An
 * uncaught exception is logged and the host keeps running too, unless FATAL_EXCEPTIONS of them land within
 * FATAL_WINDOW_MS: then the host is wedged, so it shuts down gracefully (children suspended, state flushed) and `serve`
 * exits 1; the next auto-start, under the restart cap, brings it back clean. `remove` uninstalls both.
 */
export function guardProcess(shutdown: (why: string) => Promise<void>, log: (line: string) => void = hostLog, now: () => number = Date.now) {
  const recent: number[] = [];
  const state = { fatal: false };
  const onRejection = (reason: unknown) => log(`error: unhandled rejection; the host keeps running: ${describe(reason)}`);
  const onException = (err: unknown) => {
    const t = now();
    recent.push(t);
    while (recent[0]! <= t - FATAL_WINDOW_MS) recent.shift();
    if (state.fatal || recent.length < FATAL_EXCEPTIONS) return log(`error: uncaught exception; the host keeps running: ${describe(err)}`);
    state.fatal = true;
    log(`error: ${recent.length} uncaught exceptions within ${FATAL_WINDOW_MS / 1000} s; stopping the host: ${describe(err)}`);
    void shutdown("repeated uncaught exceptions").catch((e: unknown) => log(`error: host shutdown failed: ${describe(e)}`));
  };
  process.on("unhandledRejection", onRejection);
  process.on("uncaughtException", onException);
  const remove = () => {
    process.off("unhandledRejection", onRejection);
    process.off("uncaughtException", onException);
  };
  return { state, onRejection, onException, remove };
}

/**
 * Foreground daemon; SIGTERM/SIGINT stop it gracefully. A signal while it is already stopping (a second signal, or one
 * after a `shutdown` request) stops it at once: children killed, state saved, exit 1. Once stopped the process exits
 * (1 after repeated uncaught exceptions), so nothing left running can keep it alive after host.pid is gone.
 */
async function serve(): Promise<number> {
  installProblemLog("host");
  const daemon = await startManagerHost();
  const guard = guardProcess((why) => daemon.shutdown(why));
  const onSignal = (sig: NodeJS.Signals) => {
    if (daemon.stopping()) return void daemon.forceStop(`${sig} while stopping`).finally(() => process.exit(1));
    void daemon.shutdown(sig).catch((err: unknown) => console.error(`host shutdown: ${(err as Error).message}`));
  };
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);
  await daemon.closed;
  guard.remove();
  process.exit(guard.state.fatal ? 1 : 0);
}

export const hostCommand: Command = {
  name: "host",
  summary: "Background host that owns manager sessions (start, stop, restart, status)",
  usage: USAGE,
  async run(args) {
    const [sub, ...rest] = args;
    switch (sub) {
      case "start":
        return start(jsonFlag(rest));
      case "stop":
        return stop(jsonFlag(rest));
      case "status":
        return status(jsonFlag(rest));
      case "restart":
        return restart(rest);
      case "serve":
        parseArgs({ args: rest, options: {}, allowPositionals: false });
        return serve();
      default:
        throw new CliError(sub ? `unknown host subcommand "${sub}"\n${USAGE}` : USAGE);
    }
  },
};
