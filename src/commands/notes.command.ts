import { parseArgs } from "node:util";
import { exportNoteAsset } from "../notes/notes.assets.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";

const USAGE = `Usage: claude-manager notes asset <sha> [--project=<key>]

  notes asset <sha> [--project=<key>]  Copy a picture pasted into a note to a temp file and print its path; then Read that path to look at it

A note message shows a picture as ![image](/api/notes/assets/<sha>?project=<key>): pass that sha and project key (default _global).
Write --project=<key> with the equals sign: keys often start with a dash.
Only pictures stored with notes can be copied, nothing else.

Examples:
  claude-manager notes asset 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef --project=-my-project`;

function run(args: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({ args: args.slice(1), options: { project: { type: "string" } }, allowPositionals: true });
  } catch (err) {
    throw usageError("notes", (err as Error).message.replace(/\.$/, ""), USAGE);
  }
  if (args[0] !== "asset") throw usageError("notes", args[0] ? `unknown subcommand "${args[0]}"` : "needs a subcommand", USAGE);
  const [sha, ...extra] = parsed.positionals;
  if (!sha || extra.length) throw usageError("notes asset", "needs exactly one sha", USAGE);
  console.log(exportNoteAsset(parsed.values.project, sha));
  return 0;
}

export const notesCommand: Command = {
  name: "notes",
  summary: "Copy a picture from a note to a file you can Read",
  usage: USAGE,
  run,
};
