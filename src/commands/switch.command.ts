import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import type { Config } from "../config/config.store.ts";
import { hostCall, HostDownError } from "../host/host.client.ts";
import { HOST_SESSION_ENV } from "../host/host.owned.ts";
import type { HostCall, HostResult } from "../host/host.types.ts";
import { switchTarget } from "../host/manager.switch.ts";
import { projectKeyOf } from "../host/pins.ts";
import { isSafeSessionId } from "../managers/transcript.read.ts";
import type { Command } from "./command.types.ts";

const USAGE = `Usage: claude-manager switch <division> [--manager <id>]

Switch a manager to another division's manager on the same conversation ("backend", "backend-manager" or the
division's name; "default" is the plain manager). A manager in the claude-manager host restarts after its current
turn. A session in your own terminal can't be swapped in place: this prints the command that continues it.
  --manager <id>  the manager to switch; default: this session, else the manager pinned to this directory`;

/** Seams for tests: the host, the config, the environment and the output. */
export interface SwitchDeps {
  call?: (req: HostCall) => Promise<unknown>;
  loadConfig?: () => Config | Promise<Config>;
  env?: Record<string, string | undefined>;
  cwd?: string;
  out?: (text: string) => void;
}

/** The host's managers, or null when the host is down (then nothing is host-owned). */
async function hostManagers(call: NonNullable<SwitchDeps["call"]>): Promise<HostResult<"list">["managers"] | null> {
  try {
    return ((await call({ verb: "list", args: {} })) as HostResult<"list">).managers;
  } catch (err) {
    if (err instanceof HostDownError) return null;
    throw err;
  }
}

/** Switches a host manager (after its turn), or prints how to continue a terminal session as the division's manager. */
export async function runSwitch(args: string[], d: SwitchDeps = {}): Promise<number> {
  const { values, positionals } = parseArgs({ args, options: { manager: { type: "string" } }, allowPositionals: true });
  const name = positionals.join(" ").trim();
  if (!name) throw new CliError(`division is required\n${USAGE}`);
  const env = d.env ?? process.env;
  const call = d.call ?? hostCall;
  const out = d.out ?? ((t: string) => void process.stdout.write(t));
  const target = switchTarget(await (d.loadConfig ?? loadConfig)(), name); // unknown division: lists the known ones, host up or not
  const managers = await hostManagers(call);
  const session = values.manager ?? env[HOST_SESSION_ENV] ?? env.CLAUDE_CODE_SESSION_ID;
  const key = projectKeyOf(d.cwd ?? process.cwd());
  const id = session ?? managers?.find((m) => m.pinned && m.projectKey === key)?.id;
  if (!id) throw new CliError(`no manager for this directory and no current session; pass --manager <id>\n${USAGE}`, 1, "not_found");
  if (managers?.some((m) => m.id === id)) {
    const res = (await call({ verb: "switch", args: { managerId: id, division: name, by: "loopback" } })) as HostResult<"switch">;
    out(res.outcome === "unchanged" ? `manager ${id.slice(0, 8)} already runs as the ${res.label} manager\n`
      : res.outcome === "scheduled" ? `Switching manager ${id.slice(0, 8)} to ${res.label} after its current turn\n`
      : `${res.note}\n`);
    return 0;
  }
  if (!isSafeSessionId(id)) throw new CliError(`not a session id: ${JSON.stringify(id)}`); // it goes into a command the owner pastes
  out(`Session ${id.slice(0, 8)} runs in your terminal, not in the claude-manager host, so it can't be switched in place.\n` +
    `Exit it, then run: claude --resume ${id} --agent ${target.agent}\n` +
    `Or continue it in the dashboard (Managers > Continue here) and pick ${target.label} there.\n`);
  return 0;
}

export const switchCommand: Command = {
  name: "switch",
  summary: "Switch a manager to another division's manager on the same conversation",
  usage: USAGE,
  run: (args) => runSwitch(args),
};
