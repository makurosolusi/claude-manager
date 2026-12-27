import { type Field, groupOf, isRead, type Op, pathParams, verbOf } from "./control.types.ts";
import { DRIVE_USAGE } from "../commands/managers.drive.ts";
import { OPS } from "./ops.catalog.ts";

// Usage text generated from the operations, so help can't disagree with what the parser accepts.

const HINT: Record<Field["type"], string> = { text: "text", int: "n", number: "n", bool: "true|false", list: "A,B", file: "path" };
const hintOf = (f: Field): string => f.hint ?? (f.values ? [...f.values, ...(f.nullable ? ["none"] : [])].join("|") : HINT[f.type]);

/** The commands whose subcommands are one operation group. */
export const GROUP_COMMANDS = ["agents", "managers", "claude", "machine", "privacy", "preset"] as const;
const isGroupCommand = (g: string) => (GROUP_COMMANDS as readonly string[]).includes(g);

/** The words before an operation's inputs: `agents edit`, or `app change tiers.set` for a group without its own command. */
export const commandOf = (op: Op): string =>
  isGroupCommand(groupOf(op)) ? `${groupOf(op)} ${verbOf(op)}` : `app ${isRead(op) ? "read" : "change"} ${op.id}`;

/** One synopsis: positionals, then every flag, then what every command takes. */
export function synopsis(op: Op): string {
  const words = pathParams(op).map((p) => `<${p}>`);
  const flag = (f: Field) => `--${f.name} <${hintOf(f)}>`;
  const either = (op.fields ?? []).filter((f) => f.either);
  if (either.length) words.push(either.map(flag).join("|"));
  for (const f of (op.fields ?? []).filter((f) => !f.either)) words.push(f.required ? flag(f) : `[${flag(f)}]`);
  if (!isRead(op)) words.push(op.destructive ? "--yes" : "", "[--dry-run]");
  words.push("[--json]");
  return [commandOf(op), ...words.filter(Boolean)].join(" ");
}

const SHARED = `  --json     {"ok":true,"op":...,"result":...}, or {"ok":false,"error":...} on failure
  --dry-run  check and show what would change; change nothing
  --yes      needed where shown: those are hard to undo, and print what they change first
Exit codes: 0 done, 1 failed or refused, 2 wrong usage or --yes missing.`;

const block = (op: Op) => `  ${synopsis(op)}\n      ${op.summary}`;

export const groupUsage = (group: string): string =>
  `Usage: claude-manager ${group} <subcommand>\n\n${[...OPS.filter((o) => groupOf(o) === group).map(block), ...(group === "managers" ? [DRIVE_USAGE] : [])].join("\n")}\n\n${SHARED}`;

/** `app`: every group, so one command reaches everything the pages do. */
export function appUsage(): string {
  const own = OPS.filter((o) => !isGroupCommand(groupOf(o)));
  return `Usage: claude-manager app <subcommand>

Everything the dashboard can read or change, in one command. It runs the same code as the pages, in this process:
the dashboard does not have to run. A manager's changes are recorded in the audit (app read audit.list).

  app list [--json]
      Every operation with its inputs
  app help <op>
      One operation's syntax
  app read <op> [--json]
      Read (any operation of "app list" marked read)
  app change <op> [--dry-run] [--json]
      Change (any operation marked change)
${own.map(block).join("\n")}

The agents, managers, claude, machine, privacy and preset operations also work here (app read agents.list).
Protection, sleep, notes and orders have their own commands: protect, policy, sleep, brain, orders, grant.

${SHARED}`;
}
