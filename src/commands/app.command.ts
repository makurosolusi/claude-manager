import { CliError } from "../cli.error.ts";
import { type CliDeps, jsonErrors, runOpCli } from "../control/control.cli.ts";
import { groupOf, isRead, type Op, verbOf } from "../control/control.types.ts";
import { appUsage, commandOf, GROUP_COMMANDS, groupUsage, synopsis } from "../control/control.usage.ts";
import { findOp, OPS } from "../control/ops.catalog.ts";
import type { Command } from "./command.types.ts";
import { DRIVE_VERBS, type DriveDeps, runDrive } from "./managers.drive.ts";

// `claude-manager app` (every operation) and the group commands (`agents`, `managers`, `claude`, `machine`, `privacy`).

const EXIT_USAGE = 2;
const nearest = (id: string) => {
  const group = id.split(".")[0]!;
  const same = OPS.filter((o) => groupOf(o) === group).map((o) => o.id);
  return same.length ? `One of: ${same.join(", ")}` : "Run: claude-manager app list";
};
const unknown = (id: string | undefined) => new CliError(id ? `no operation "${id}". ${nearest(id)}` : "missing operation. Run: claude-manager app list", EXIT_USAGE);

function op(id: string | undefined, read: boolean): Op {
  const found = id ? findOp(id) : undefined;
  if (!found) throw unknown(id);
  if (isRead(found) !== read) throw new CliError(`${found.id} ${read ? "changes something" : "only reads"}. Run: claude-manager app ${read ? "change" : "read"} ${found.id}`, EXIT_USAGE);
  return found;
}

export const opList = () => OPS.map((o) => ({ op: o.id, kind: isRead(o) ? "read" : "change", destructive: o.destructive === true, command: `claude-manager ${synopsis(o)}`, summary: o.summary }));

/** Runs `claude-manager app ...`; returns the exit code. */
export async function runApp(args: string[], deps: CliDeps = {}): Promise<number> {
  const out = deps.out ?? ((t: string) => void console.log(t));
  const [sub, id, ...rest] = args;
  return jsonErrors(args.includes("--json"), out, async () => {
    switch (sub) {
      case "list":
        if (args.slice(1).some((a) => a !== "--json")) throw new CliError(`app list takes no arguments. Run: claude-manager app list`, EXIT_USAGE);
        if (args.includes("--json")) out(JSON.stringify({ ok: true, ops: opList() }));
        else for (const o of opList()) out(`${o.kind.padEnd(6)} ${o.command}\n       ${o.summary}`);
        return 0;
      case "help": {
        const found = id ? findOp(id) : undefined;
        if (!found) throw unknown(id);
        out(`Usage: claude-manager ${synopsis(found)}\n\n${found.summary}`);
        return 0;
      }
      case "read": case "change":
        return runOpCli(op(id, sub === "read"), rest, deps);
      default:
        throw new CliError(`${sub ? `unknown app subcommand "${sub}"` : "missing subcommand"}. Run: claude-manager app list`, EXIT_USAGE);
    }
  });
}

export const appCommand: Command = { name: "app", summary: "Read or change anything the dashboard can, without opening it", usage: appUsage(), run: (args) => runApp(args) };

const SUMMARY: Record<(typeof GROUP_COMMANDS)[number], string> = {
  agents: "List, create, edit, enable, disable or delete agents",
  managers: "List, start, message, rename, resume or stop managers",
  claude: "Claude Code settings, CLAUDE.md, skills, plugins, MCP and hooks",
  machine: "Processes, disk use, cleanup and trash",
  privacy: "Privacy mode of the running dashboard",
  preset: "Pick how Claude asks: Auto, Manual, Accept edits, Plan, skip permissions, or your own",
};

/** Runs `claude-manager <group> <verb> ...`; `app` runs the same operations. */
export async function runGroup(group: string, args: string[], deps: DriveDeps = {}): Promise<number> {
  const out = deps.out ?? ((t: string) => void console.log(t));
  // `preset`, and `preset show` without a name, answer "which one, and which are there".
  const flagsOnly = (a: string[]) => a.every((w) => w.startsWith("--"));
  const asList = group === "preset" && (flagsOnly(args) || (args[0] === "show" && flagsOnly(args.slice(1))));
  const [verb, ...rest] = asList ? ["list", ...args.filter((w) => w !== "show")] : args;
  return jsonErrors(args.includes("--json"), out, async () => {
    if (group === "managers" && (DRIVE_VERBS.includes(verb as never) || (verb === "message" && rest.includes("--wait")))) return runDrive(verb as "message" | "wait" | "reply", rest, deps);
    const found = OPS.find((o) => groupOf(o) === group && verbOf(o) === verb);
    if (found) return runOpCli(found, rest, deps);
    const all = [...OPS.filter((o) => groupOf(o) === group).map(commandOf), ...(group === "managers" ? DRIVE_VERBS.map((v) => `managers ${v}`) : [])];
    throw new CliError(`${verb ? `unknown ${group} subcommand "${verb}"` : `${group}: missing subcommand`}. One of: ${all.join(", ")}`, EXIT_USAGE);
  });
}

export const groupCommands: Command[] = GROUP_COMMANDS.map((name) => ({ name, summary: SUMMARY[name], usage: groupUsage(name), run: (args) => runGroup(name, args) }));
