import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { addNote, editNote, listNotes, moveNote, pinNote, removeNote, searchNotes, type Actor } from "../brain/brain.memory.ts";
import type { MemoryItem, MemoryScope } from "../brain/brain.memory.types.ts";
import { toSectionId } from "../brain/brain.update.ts";
import { CliError } from "../cli.error.ts";
import { projectKeyOf } from "../host/pins.ts";
import type { Command } from "./command.types.ts";

const USAGE = `Usage: claude-manager brain <subcommand> [--global] [--project <dir>]

  brain list [--json]                    Notes for every project, then this project's
  brain search <words...> [--json]       Notes holding every word (archive included); counts as a use
  brain add "<text>" [--section <s>] [--pin]
                                         Add a project note (default section: conventions), or a global one with --global
  brain edit <id> "<text>"               Change a note (g<n> = global, b<n> = project)
  brain rm <id>                          Remove a note
  brain pin <id> [--off]                 Pin (always injected) or unpin a note
  brain move <id> [--section <s>]        Move a note between global and this project

  --global       only notes for every project
  --project <dir> the project (default: this directory)`;

const OPTIONS = {
  global: { type: "boolean", default: false }, project: { type: "string" }, json: { type: "boolean", default: false },
  section: { type: "string" }, pin: { type: "boolean", default: false }, off: { type: "boolean", default: false },
} as const;

/** The writer from this process's env only: the host manager id, else the Claude Code session, else the owner's terminal. */
export function actorFromEnv(env: NodeJS.ProcessEnv = process.env): Actor {
  const id = env.CLAUDE_MANAGER_HOST_SESSION || env.CLAUDE_CODE_SESSION_ID;
  return id ? `manager:${id}` : "owner";
}

const scopeOfId = (id: string | undefined): MemoryScope => {
  if (!id || !/^[gb]\d+$/.test(id)) throw new CliError(`expected a note id like g3 or b12\n${USAGE}`);
  return id.startsWith("g") ? "global" : "project";
};

const sectionOf = (raw: string | undefined) => {
  if (raw === undefined) return undefined;
  const s = toSectionId(raw);
  if (!s) throw new CliError(`unknown section "${raw}"`);
  return s;
};

const line = (n: MemoryItem) => {
  const when = (n.lastUsedAt ?? n.createdAt).slice(0, 10);
  return `${n.id.padEnd(5)} ${n.pinned ? "*" : " "} ${n.scope === "global" ? "global " : "project"}  ${when}  ${n.uses}x  ${n.source.by}  ${n.text}${n.archived ? " (archived)" : ""}`;
};

function print(notes: MemoryItem[], json: boolean, empty: string): number {
  if (json) console.log(JSON.stringify(notes, null, 2));
  else if (!notes.length) console.log(empty);
  else for (const n of notes) console.log(line(n));
  return 0;
}

async function run(args: string[]): Promise<number> {
  const [sub, ...rest] = args;
  const { values: v, positionals: pos } = parseArgs({ args: rest, options: OPTIONS, allowPositionals: true });
  const key = projectKeyOf(resolve(v.project ?? process.cwd()));
  const scope: MemoryScope | undefined = v.global ? "global" : undefined;
  const actor = actorFromEnv();
  switch (sub) {
    case "list":
      return print(listNotes({ scope, key }), v.json, "No notes yet. Add one with: claude-manager brain add \"<text>\"");
    case "search":
      return print(await searchNotes(pos.join(" "), { scope, key }), v.json, "No notes match.");
    case "add": {
      const r = await addNote({ scope: scope ?? "project", text: pos.join(" "), actor, key, section: sectionOf(v.section), pinned: v.pin });
      console.log(r.merged ? `already noted as ${r.item.id}: ${r.item.text}` : `added ${r.item.id}. ${r.saved}`);
      return 0;
    }
    case "edit":
      console.log(`changed ${(await editNote(scopeOfId(pos[0]), pos[0]!, pos.slice(1).join(" "), actor, key)).id}`);
      return 0;
    case "rm":
      console.log(`removed ${(await removeNote(scopeOfId(pos[0]), pos[0]!, actor, key)).id}`);
      return 0;
    case "pin":
      console.log(`${v.off ? "unpinned" : "pinned"} ${(await pinNote(scopeOfId(pos[0]), pos[0]!, !v.off, actor, key)).id}`);
      return 0;
    case "move": {
      const moved = await moveNote(scopeOfId(pos[0]), pos[0]!, actor, key, sectionOf(v.section));
      console.log(`moved to ${moved.scope} as ${moved.id}`);
      return 0;
    }
    default:
      throw new CliError(sub ? `unknown brain subcommand "${sub}"\n${USAGE}` : USAGE);
  }
}

export const brainCommand: Command = { name: "brain", summary: "List, search and change brain notes (global and per project)", usage: USAGE, run };
