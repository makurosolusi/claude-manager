import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { managersSettings } from "../config/config.managers.ts";
import { loadConfig } from "../config/config.store.ts";
import { callerOf } from "../control/control.caller.ts";
import { ownerOnly } from "../policy/policy.owner.ts";
import { isLoopbackBind } from "../server/access.guard.ts";
import { DEFAULT_DASHBOARD_PORT } from "../server/dashboard.api.ts";
import { pairUrl } from "../server/devices.api.ts";
import { listDevices, pairCode, revoke } from "../server/devices.store.ts";
import type { Command } from "./command.types.ts";

const USAGE = `Usage: claude-manager devices <subcommand>

  devices pair            Print a one-time pair code and URL for a phone (valid 10 minutes)
  devices list            Paired devices
  devices revoke <id>     Unpair one device; its open pages lose access at once
  devices revoke --all    Unpair every device`;

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

async function pairCmd(): Promise<number> {
  const config = await loadConfig();
  const { dashboardHost: bind, allowedHosts } = managersSettings(config).settings;
  const { code, expiresAt } = await pairCode();
  console.log(`code: ${code}`);
  console.log(`url:  ${pairUrl(bind, config.dashboardPort ?? DEFAULT_DASHBOARD_PORT, code, allowedHosts[0])}`);
  console.log(`expires at ${clock(expiresAt)} (single use)`);
  // The CLI only sees config; a one-off `dashboard --host` bind is not visible here.
  if (isLoopbackBind(bind) && allowedHosts.length === 0) console.log("phones reach the dashboard only when it runs with --host 0.0.0.0 (or a LAN/VPN address)");
  return 0;
}

function listCmd(): number {
  const devices = listDevices();
  if (devices.length === 0) return console.log("no paired devices"), 0;
  for (const d of devices) console.log(`${d.id}  ${d.name}  paired ${d.createdAt.slice(0, 10)}  last seen ${d.lastSeenAt.slice(0, 16).replace("T", " ")}  ${d.ua}`);
  return 0;
}

async function revokeCmd(rest: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args: rest, options: { all: { type: "boolean", default: false } }, allowPositionals: true });
  if (values.all === (positionals.length === 1) || positionals.length > 1) throw new CliError(`give one device id or --all\n${USAGE}`);
  const gone = await revoke(values.all ? "*" : positionals[0]!);
  if (!values.all && gone.length === 0) throw new CliError(`device ${positionals[0]} not found (see: claude-manager devices list)`, 1, "not_found");
  console.log(`revoked ${gone.length} device${gone.length === 1 ? "" : "s"}`);
  return 0;
}

/** `env` is a test seam. */
export async function runDevices(args: string[], deps: { env?: NodeJS.ProcessEnv } = {}): Promise<number> {
  const [sub, ...rest] = args;
  switch (sub) {
    case "pair":
      ownerOnly(callerOf(deps.env), "pair a phone");
      return pairCmd();
    case "list":
      return listCmd();
    case "revoke":
      return revokeCmd(rest);
    default:
      throw new CliError(sub ? `unknown devices subcommand "${sub}"\n${USAGE}` : USAGE);
  }
}

export const devicesCommand: Command = {
  name: "devices",
  summary: "Pair, list and revoke phones that use the dashboard",
  usage: USAGE,
  run: (args) => runDevices(args),
};
