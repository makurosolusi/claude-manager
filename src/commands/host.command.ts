import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { hostCall, pingHost } from "../host/host.client.ts";
import { startManagerHost } from "../host/host.daemon.ts";
import { ensureHost, markStoppedByOwner } from "../host/host.ensure.ts";
import { HOST_STOP_WAIT_MS, restartHost, waitHostExit } from "../host/host.restart.ts";
import { busyChats, busyText, waitIdle, WHEN_IDLE_MAX_MS, type BusyChat } from "../host/host.busy.ts";
import { restartServiceIfInstalled } from "../service/service.manager.ts";
import { pidAlive } from "../storage/file.lock.owner.ts";
import { hostLog } from "../host/host.state.ts";
import { HOST_SESSION_ENV } from "../host/host.owned.ts";
import type { Command } from "./command.types.ts";

const USAGE = `Usage: claude-manager host <subcommand>

  host start [--json]    Start the background host that owns manager sessions (no-op when running)
  host stop [--json]     Suspend every manager and stop the host
  host status [--json]   pid, uptime and manager count, or "host not running"
  host restart [--json] [--force] [--when-idle]
                         Restart the host (managers suspend and resume on their next message) and the dashboard service.
                         Refused while a chat is busy (a turn, worker or background shell): --when-idle waits up to 2 h, --force cuts them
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

async function stop(json: boolean): Promise<number> {
  // Before the shutdown ask: the dashboard tick must see an owner stop, not a crash, and leave the host down.
  markStoppedByOwner();
  const live = await pingHost();
  if (!live) return out(json, { stopped: false, running: false }, "host not running"), 0;
  await hostCall({ verb: "shutdown", args: {} });
  await waitHostExit(live.pid, stopWait.isAlive, stopWait.timeoutMs);
  out(json, { stopped: true, pid: live.pid }, `host stopped (pid ${live.pid}); managers suspended`);
  return 0;
}

/** What `host restart` runs; tests replace it (`busyChats`/`waitIdle` default to the host's answer). */
export const restartDeps: {
  restartHost: () => Promise<number | null>; startHost: () => Promise<{ pid: number }>; restartService: () => Promise<boolean>;
  busyChats?: () => Promise<BusyChat[]>; waitIdle?: () => Promise<BusyChat[]>;
} = {
  restartHost,
  startHost: () => ensureHost({ allowStart: true, explicit: true }),
  restartService: () => restartServiceIfInstalled(),
  busyChats: () => busyChats(),
  waitIdle: () => waitIdle(),
};

/**
 * Restarts the engine the way `install`/`update` do (install.command.ts goLive): the host, then the dashboard when it runs
 * as the service. A host that was down is started. A dashboard started by hand keeps running; it reconnects to the new host.
 */
export async function restartEngine(d = restartDeps, env: NodeJS.ProcessEnv = process.env, o: { force?: boolean; whenIdle?: boolean } = {}): Promise<{ pid: number; serviceRestarted: boolean }> {
  // The host marks every chat it runs; a restart from inside one would stop the chat that asked for it.
  if (env[HOST_SESSION_ENV]) throw new CliError("host restart: refused inside a chat the host runs, because it would stop this chat. Ask the owner to use Restart Engine in the app, or to run claude-manager host restart in a terminal", 1, "conflict");
  // A restart kills every chat child and its workers: refused while any is busy, unless forced or waited out.
  if (!o.force) {
    const busy = o.whenIdle ? await (d.waitIdle ?? waitIdle)() : await (d.busyChats ?? busyChats)();
    if (busy.length) {
      const why = o.whenIdle ? `still busy after ${WHEN_IDLE_MAX_MS / 3600_000} h` : "a restart would kill them";
      throw new CliError(`host restart: refused, ${busyText(busy)}; ${why}. Wait for them, use --when-idle, or --force`, 1, "conflict");
    }
  }
  const pid = (await d.restartHost()) ?? (await d.startHost()).pid;
  return { pid, serviceRestarted: await d.restartService() };
}

async function restart(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { json: { type: "boolean", default: false }, force: { type: "boolean", default: false }, "when-idle": { type: "boolean", default: false } }, allowPositionals: false });
  const json = values.json as boolean;
  const r = await restartEngine(restartDeps, process.env, { force: values.force as boolean, whenIdle: values["when-idle"] as boolean });
  out(json, { restarted: true, ...r }, `host restarted (pid ${r.pid})${r.serviceRestarted ? "; dashboard service restarted" : "; no dashboard service to restart"}`);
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
