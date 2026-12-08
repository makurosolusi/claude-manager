import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import { DEFAULT_DASHBOARD_PORT } from "../server/dashboard.api.ts";
import { defaultDeps, serviceOp, serviceStatus, unsupportedMessage, type ServiceDeps, type ServiceOp, type ServiceStatus } from "../service/service.manager.ts";
import type { Command } from "./command.types.ts";

const USAGE = `Usage: claude-manager service <subcommand>

Runs the dashboard under the OS supervisor (launchd on macOS, systemd --user on
Linux, a Task Scheduler task on Windows): it starts at login and restarts after a crash. The host stays separate.

  service install      Install and start the service (stop a dashboard started by hand first)
  service status       Installed, running, pid, unit file and log path [--json]
  service start        Start the installed service
  service stop         Stop it until the next login (or the next start)
  service restart      Restart it
  service logs         Print the last lines of the log [-n <lines>] [-f]
  service uninstall    Stop the service and remove its unit file`;

const OPS: readonly string[] = ["install", "uninstall", "start", "stop", "restart"];
const DEFAULT_LOG_LINES = "50";

/** Status as text lines for the terminal. */
export function formatStatus(s: ServiceStatus): string {
  if (!s.supported) return s.message ?? unsupportedMessage(s.platform);
  const state = !s.installed ? "not installed" : s.running ? `running${s.pid ? ` (pid ${s.pid})` : ""}` : "installed, not running";
  const lines = [`service: ${state}`, `log: ${s.logPath}`];
  if (s.unitPath && s.installed) lines.push(`unit: ${s.unitPath}`);
  if (s.message) lines.push(s.message);
  return lines.join("\n");
}

async function logs(args: string[], path: string): Promise<number> {
  const { values } = parseArgs({ args, options: { n: { type: "string", short: "n", default: DEFAULT_LOG_LINES }, f: { type: "boolean", short: "f", default: false } } });
  if (!/^\d+$/.test(values.n!)) throw new CliError(`invalid -n "${values.n}": use a number of lines`);
  if (!(await Bun.file(path).exists())) return console.log(`no log yet at ${path}`), 0;
  if (process.platform === "win32") {
    if (values.f) throw new CliError(`service logs -f is not supported on Windows; in PowerShell run: Get-Content -Wait -Tail 50 "${path}"`);
    console.log((await Bun.file(path).text()).split(/\r?\n/).slice(-Number(values.n!) - 1).join("\n"));
    return 0;
  }
  const tail = Bun.spawn(["tail", "-n", values.n!, ...(values.f ? ["-f"] : []), path], { stdio: ["ignore", "inherit", "inherit"] });
  return await tail.exited;
}

/** The command with injectable deps; tests pass a fake runner. */
export async function runService(args: string[], deps: ServiceDeps = defaultDeps()): Promise<number> {
  const [sub, ...rest] = args;
  const status = await serviceStatus(deps);
  if (!status.supported) {
    console.error(`error: ${status.message}`);
    return 1;
  }
  if (sub === "status") {
    const { values } = parseArgs({ args: rest, options: { json: { type: "boolean", default: false } } });
    console.log(values.json ? JSON.stringify(status) : formatStatus(status));
    return 0;
  }
  if (sub === "logs") return logs(rest, status.logPath);
  if (!sub || !OPS.includes(sub)) throw new CliError(`unknown service subcommand "${sub ?? ""}"\n\n${USAGE}`);
  const port = (await loadConfig()).dashboardPort ?? DEFAULT_DASHBOARD_PORT;
  console.log(formatStatus(await serviceOp(sub as ServiceOp, port, deps)));
  return 0;
}

export const serviceCommand: Command = {
  name: "service",
  summary: "Keep the dashboard running in the background (launchd / systemd / Task Scheduler)",
  usage: USAGE,
  run: (args) => runService(args),
};
