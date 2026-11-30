import { CliError } from "../cli.error.ts";
import type { Command } from "../commands/command.types.ts";
import { CAPABILITIES } from "../policy/policy.presets.ts";
import { cliName } from "./guide.cli.ts";
import { fill, type Synopsis, synopses } from "./guide.usage.ts";

// Wrong usage answers with the one line that works, for what was attempted ("Try: ...").

/** A message about how the command was typed, as opposed to the state it found. */
const USAGE_PROBLEM = /Usage:|--[\w-]+ (?:is required|must be|needs)|\bmissing\b|unknown (?:\w+ )?(?:subcommand|arguments|capability|option)|pass --yes|takes exactly one|nothing to change|\bexpected\b/;
const ROW_RE = /^[A-Za-z0-9_.:-]{1,64}$/;

/** A typed word an example may repeat: only what is valid there whatever the state. */
export function knownWord(placeholder: string, value: string): boolean {
  if (placeholder === "row" || placeholder === "agent") return ROW_RE.test(value) && !["main", "manager"].includes(value);
  if (placeholder === "cap,...") return value.split(",").every((c) => (CAPABILITIES as readonly string[]).includes(c));
  return placeholder === "capability" && (CAPABILITIES as readonly string[]).includes(value);
}

/** The synopsis the typed arguments are closest to: the longest literal prefix, then the first. */
function closest(c: Command, args: readonly string[]): Synopsis | undefined {
  const typed = [c.name, ...args];
  const list = synopses(c);
  const depth = (s: Synopsis) => { const w = s.key.split(" "); return w.every((x, i) => x === typed[i]) ? w.length : 0; };
  return list.toSorted((a, b) => depth(b) - depth(a))[0];
}

/** The one-line correct command for what was attempted. */
export function tryLine(c: Command, args: readonly string[]): string {
  const s = closest(c, args);
  if (!s) return `${cliName()} guide ${c.name}`;
  const given = args.slice(s.key.split(" ").length - 1);
  const flag = given.findIndex((w) => w.startsWith("-"));
  return `${cliName()} ${fill(s, { given: flag < 0 ? given : given.slice(0, flag), known: knownWord })}`;
}

/** Edits between two short words; only used to name the command a typo meant. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

/** The example for an unknown command: the nearest command's, else the guide. */
export function tryUnknown(commands: readonly Command[], name: string, args: readonly string[] = []): string {
  const near = commands.map((c) => ({ c, d: c.name.startsWith(name) && name.length > 2 ? 0 : distance(name, c.name) })).sort((a, b) => a.d - b.d)[0];
  return near && near.d <= 2 ? tryLine(near.c, args) : `${cliName()} guide`;
}

/** `err` with the line that works appended when it is about how the command was typed; any other error unchanged. */
export function withTry(err: unknown, c: Command, args: readonly string[]): unknown {
  const e = err as { code?: string; message?: string };
  const parse = typeof e?.code === "string" && e.code.startsWith("ERR_PARSE_ARGS");
  const bad = err instanceof CliError && err.reason === "invalid" && USAGE_PROBLEM.test(err.message);
  if ((!parse && !bad) || e.message!.includes("\nTry: ")) return err;
  return new CliError(`${e.message}\nTry: ${tryLine(c, args)}`, bad ? (err as CliError).exitCode : 1);
}
