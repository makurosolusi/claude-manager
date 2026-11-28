import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { hostCall, pingHost } from "../host/host.client.ts";
import { runDaemon } from "../host/host.daemon.ts";
import { ensureHost } from "../host/host.ensure.ts";
import type { Command } from "./command.types.ts";

const USAGE = `Usage: claude-manager host <subcommand>

  host start [--json]    Start the background host that owns manager sessions (no-op when running)
  host stop [--json]     Suspend every manager and stop the host
  host status [--json]   pid, uptime and manager count, or "host not running"
  host serve             Run the host in the foreground (what start runs detached)`;

/** How long `stop` waits for the host to close its socket (children get ≤ 10 s each, PLAN/10 §4.1). */
export const HOST_STOP_WAIT_MS = 20_000;
const POLL_MS = 100;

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
  const r = await ensureHost({ allowStart: true });
  out(json, r, r.started ? `host started (pid ${r.pid})` : `host already running (pid ${r.pid})`);
  return 0;
}

async function stop(json: boolean): Promise<number> {
  const live = await pingHost();
  if (!live) return out(json, { stopped: false, running: false }, "host not running"), 0;
  await hostCall({ verb: "shutdown", args: {} });
  const deadline = Date.now() + HOST_STOP_WAIT_MS;
  while (await pingHost({ timeoutMs: 1000 })) {
    if (Date.now() > deadline) throw new CliError(`host pid ${live.pid} is still stopping after ${HOST_STOP_WAIT_MS / 1000} s`, 1, "conflict");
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

/** Foreground daemon; SIGTERM/SIGINT stop it gracefully. */
async function serve(): Promise<number> {
  // TODO(managers-wave2): pass the manager registry's handlers and onShutdown here (PLAN/10 §14 Wave 1 seam).
  const daemon = await runDaemon({});
  const onSignal = (sig: NodeJS.Signals) => void daemon.shutdown(sig).catch((err: unknown) => console.error(`host shutdown: ${(err as Error).message}`));
  process.once("SIGTERM", onSignal);
  process.once("SIGINT", onSignal);
  await daemon.closed;
  return 0;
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
