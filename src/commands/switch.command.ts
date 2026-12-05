import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import type { Config } from "../config/config.store.ts";
import { hostCall, HostDownError } from "../host/host.client.ts";
import { HOST_SESSION_ENV } from "../host/host.owned.ts";
import type { HostCall, HostResult } from "../host/host.types.ts";
import { switchTarget } from "../host/manager.switch.ts";
import { projectKeyOf, projectRootOf } from "../host/pins.ts";
import { switchTerminalSession } from "../divisions/divisions.terminal.ts";
import type { Command } from "./command.types.ts";

const USAGE = `Usage: claude-manager switch <division> [--manager <id>] [--force]

Switch a manager to another division's manager on the same conversation ("backend", "backend-manager" or the
division's name; "default" is the plain manager). A manager in the claude-manager host restarts after its current
turn. For a session in your own terminal it makes the division this project's default (the "agent" in
.claude/settings.local.json) and tells you to type /restart in that session.
  --manager <id>  the manager to switch; default: this session, else the manager pinned to this directory
  --force         replace an "agent" you set yourself in .claude/settings.local.json (a backup is kept)`;

/** The options of `switch`; `divisions --brief` parses the same ones. */
export const SWITCH_OPTIONS = { manager: { type: "string" }, force: { type: "boolean", default: false } } as const;

/** Seams for tests: the host, the config, the environment and the output. */
export interface SwitchDeps {
  call?: (req: HostCall) => Promise<unknown>;
  loadConfig?: () => Config | Promise<Config>;
  env?: Record<string, string | undefined>;
  cwd?: string;
  out?: (text: string) => void;
  switchTerminal?: typeof switchTerminalSession;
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

/** Switches a host manager (after its turn), or sets the project's division for a terminal session and prints the /restart line. */
export async function runSwitch(args: string[], d: SwitchDeps = {}): Promise<number> {
  const { values, positionals } = parseArgs({ args, options: SWITCH_OPTIONS, allowPositionals: true });
  const name = positionals.join(" ").trim();
  if (!name) throw new CliError(`division is required\n${USAGE}`);
  const env = d.env ?? process.env;
  const call = d.call ?? hostCall;
  const out = d.out ?? ((t: string) => void process.stdout.write(t));
  switchTarget(await (d.loadConfig ?? loadConfig)(), name); // unknown division: lists the known ones, host up or not
  const managers = await hostManagers(call);
  const session = values.manager ?? env[HOST_SESSION_ENV] ?? env.CLAUDE_CODE_SESSION_ID;
  const cwd = d.cwd ?? process.cwd();
  const key = projectKeyOf(cwd);
  const id = session ?? managers?.find((m) => m.pinned && m.projectKey === key)?.id;
  if (id && managers?.some((m) => m.id === id)) {
    const res = (await call({ verb: "switch", args: { managerId: id, division: name, by: "loopback" } })) as HostResult<"switch">;
    out(res.outcome === "unchanged" ? `manager ${id.slice(0, 8)} already runs as the ${res.label} manager\n`
      : res.outcome === "scheduled" ? `Switching manager ${id.slice(0, 8)} to ${res.label} after its current turn\n`
      : `${res.note}\n`);
    return 0;
  }
  // Not host-owned: Claude Code reads the agent from the project's settings on /restart.
  const project = env.CLAUDE_PROJECT_DIR || projectRootOf(cwd);
  out(`${await (d.switchTerminal ?? switchTerminalSession)(name, project, { force: values.force })}\n`);
  return 0;
}

export const switchCommand: Command = {
  name: "switch",
  summary: "Switch a manager to another division's manager on the same conversation",
  usage: USAGE,
  run: (args) => runSwitch(args),
};
