import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { hostCall, pingHost } from "../host/host.client.ts";
import { startManagerHost } from "../host/host.daemon.ts";
import { ensureHost, markStoppedByOwner } from "../host/host.ensure.ts";
import { hostLog } from "../host/host.state.ts";
import type { Command } from "./command.types.ts";

const USAGE = `Usage: claude-manager host <subcommand>

  host start [--json]    Start the background host that owns manager sessions (no-op when running)
  host stop [--json]     Suspend every manager and stop the host
  host status [--json]   pid, uptime and manager count, or "host not running"
  host serve             Run the host in the foreground (what start runs detached)`;

/** How long `stop` waits for the host process to exit: the socket closes first, children then get ≤ 10 s each (PLAN/10 §4.1). */
export const HOST_STOP_WAIT_MS = 25_000;
const POLL_MS = 100;

/** True while `pid` is a live process (EPERM means it exists but is not ours). */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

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
  const deadline = Date.now() + stopWait.timeoutMs;
  while (stopWait.isAlive(live.pid)) {
    if (Date.now() > deadline) {
      throw new CliError(`host pid ${live.pid} is still stopping after ${stopWait.timeoutMs / 1000} s; managers may still be suspending. Check \`claude-manager host status\`, or run \`kill ${live.pid}\` if it is stuck.`, 1, "conflict");
    }
    await Bun.sleep(POLL_MS);
  }
  out(json, { stopped: true, pid: live.pid }, `host stopped (pid ${live.pid}); managers suspended`);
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

/** Foreground daemon; SIGTERM/SIGINT stop it gracefully. Exit 1 when it stopped on repeated uncaught exceptions. */
async function serve(): Promise<number> {
  const daemon = await startManagerHost();
  const guard = guardProcess((why) => daemon.shutdown(why));
  const onSignal = (sig: NodeJS.Signals) => void daemon.shutdown(sig).catch((err: unknown) => console.error(`host shutdown: ${(err as Error).message}`));
  process.once("SIGTERM", onSignal);
  process.once("SIGINT", onSignal);
  await daemon.closed;
  guard.remove();
  return guard.state.fatal ? 1 : 0;
}

export const hostCommand: Command = {
  name: "host",
  summary: "Background host that owns manager sessions (start, stop, status)",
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
      case "serve":
        parseArgs({ args: rest, options: {}, allowPositionals: false });
        return serve();
      default:
        throw new CliError(sub ? `unknown host subcommand "${sub}"\n${USAGE}` : USAGE);
    }
  },
};
