import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { actorOfBy, addNote, doneNote, editNote, listNotes, moveNote, pinNote, NOTES_LIMIT_MAX, removeNote, searchPage, type Actor } from "../brain/brain.memory.ts";
import type { MemoryItem, MemoryScope } from "../brain/brain.memory.types.ts";
import { isOwnerRule } from "../brain/brain.profile.ts";
import { splitRefArgs } from "../brain/brain.refs.ts";
import { exportNotes, importNotes, parseExport, withStructure } from "../brain/brain.transfer.ts";
import { toSectionId } from "../brain/brain.update.ts";
import { CliError } from "../cli.error.ts";
import { callerOf } from "../control/control.caller.ts";
import { projectKeyOf } from "../host/pins.ts";
import type { Command } from "./command.types.ts";

const USAGE = `Usage: claude-manager brain <subcommand> [--global] [--project <dir>]

  brain list [--json]                    Notes for every project, then this project's
  brain search <words...> [--limit <n>] [--json]
                                         Best notes holding every word (archive included; default 10, max 30); counts as a use
  brain add "<text>" [--section <s>] [--why "<why>"] [--pin] [--ref role:coder]
                                         Add a project note (default section: conventions), or a global one with --global
  brain edit <id> "<text>"               Change a note (g<n> = global, b<n> = project)
  brain done <id>                        Mark an open task (project note in section tasks) done
  brain rm <id>                          Remove a note
  brain pin <id> [--off]                 Pin (always injected) or unpin a note
  brain move <id> [--section <s>]        Move a note between global and this project
  brain export [--json]                  Every note as JSON with sections, why, pins, times and source (print it, or redirect to a file)
  brain import notes.json [--dry-run]    Add the notes of an export that are not here yet; keeps sections, why and pins

  --ref          up to 3: a file path or commit:<sha> the note rests on (the note shows (stale?) once it changes), or who wrote it (role:<x>, model:<x>)
  --global       only notes for every project
  --project <dir> the project (default: this directory)`;

const OPTIONS = {
  global: { type: "boolean", default: false }, project: { type: "string" }, json: { type: "boolean", default: false },
  "dry-run": { type: "boolean", default: false }, section: { type: "string" }, why: { type: "string" }, pin: { type: "boolean", default: false }, ref: { type: "string", multiple: true }, off: { type: "boolean", default: false }, limit: { type: "string" },
} as const;

/** The writer, as every control command sees it. */
export const actorFromEnv = (env: NodeJS.ProcessEnv = process.env): Actor => actorOfBy(callerOf(env).by);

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

const SHOW_CHARS = 100;
const clip = (t: string) => (t.length > SHOW_CHARS ? `${t.slice(0, SHOW_CHARS - 1).trimEnd()}…` : t);
/** The one readable line every write prints. */
const said = (what: string) => console.log(`Brain: ${what}`);

const PIN_HINT = "To make it a rule for every manager, pin it on the Brain page.";

const line = (n: MemoryItem) => {
  const when = (n.lastUsedAt ?? n.createdAt).slice(0, 10);
  return `${n.id.padEnd(5)} ${n.pinned ? "*" : " "} ${n.scope === "global" ? "global " : "project"}  ${when}  ${n.uses}x  ${n.source.by}  ${n.text}${n.archived ? " (archived)" : ""}`;
};

function print(notes: MemoryItem[], json: boolean, empty: string): number {
  if (json) console.log(JSON.stringify(notes.map(withStructure), null, 2));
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
    case "search": {
      const page = await searchPage(pos.join(" "), { scope, key, limit: v.limit === undefined ? undefined : Number(v.limit) });
      print(page.notes, v.json, "No notes match.");
      if (page.more && !v.json) console.log(`+${page.more} more (narrow the words or use --limit, max ${NOTES_LIMIT_MAX})`);
      return 0;
    }
    case "add": {
      const { by, refs } = splitRefArgs(v.ref);
      const r = await addNote({ scope: scope ?? "project", text: pos.join(" "), actor, key, cwd: resolve(v.project ?? process.cwd()), section: sectionOf(v.section), why: v.why, pinned: v.pin, ...(by ? { by } : {}), refs });
      const sec = r.item.section ? ` (${r.item.section})` : "";
      said(r.merged ?`already noted as ${r.item.id}${sec} — ${clip(r.item.text)}` : `added ${r.item.id}${sec} — ${clip(r.item.text)}${r.saved === "Saved" ? "" : ` [${r.saved}]`}`);
      if (v.pin && scope === "global" && !isOwnerRule(r.item)) console.log(PIN_HINT);
      return 0;
    }
    case "edit":
      said(`edited ${(await editNote(scopeOfId(pos[0]), pos[0]!, pos.slice(1).join(" "), actor, key)).id}`);
      return 0;
    case "done":
      if (scopeOfId(pos[0]) === "global") throw new CliError("done applies to project tasks (b<n>), not global notes");
      said(`${(await doneNote(pos[0]!, actor, key)).id} done`);
      return 0;
    case "rm":
      said(`removed ${(await removeNote(scopeOfId(pos[0]), pos[0]!, actor, key)).id}`);
      return 0;
    case "pin": {
      const n = await pinNote(scopeOfId(pos[0]), pos[0]!, !v.off, actor, key);
      said(`${v.off ? "unpinned" : "pinned"} ${n.id}`);
      if (n.pinned && n.scope === "global" && !isOwnerRule(n)) console.log(PIN_HINT);
      return 0;
    }
    case "move": {
      const moved = await moveNote(scopeOfId(pos[0]), pos[0]!, actor, key, sectionOf(v.section));
      said(`moved ${pos[0]} to ${moved.scope} as ${moved.id}`);
      return 0;
    }
    case "export":
      console.log(JSON.stringify(exportNotes({ scope, key }), null, 2));
      return 0;
    case "import": {
      if (v.global) throw new CliError("brain import takes every note in the file; --global applies to export only");
      if (!pos[0]) throw new CliError(`brain import needs a file (brain import notes.json)\n${USAGE}`);
      const file = resolve(pos[0]);
      const f = Bun.file(file);
      if (!(await f.exists())) throw new CliError(`brain import: ${file} not found`, 1, "not_found");
      const r = await importNotes(parseExport(await f.text(), file), { key, actor, dryRun: v["dry-run"] });
      said(`${v["dry-run"] ? "would add" : "added"} ${r.added}, skipped ${r.skipped} already present (of ${r.total})`);
      return 0;
    }
    default:
      throw new CliError(sub ? `unknown brain subcommand "${sub}"\n${USAGE}` : USAGE);
  }
}

export const brainCommand: Command = { name: "brain", summary: "List, search and change brain notes (global and per project)", usage: USAGE, run };
