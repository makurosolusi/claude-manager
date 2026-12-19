import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { appDir } from "../app.paths.ts";
import type { HostHandlers } from "../host/host.socket.ts";
import { TASKS_TICK_MS } from "../tasks/tasks.types.ts";
import { storeStaged, sweepStaging } from "./notes.assets.ts";
import { cleanAuthor } from "./notes.author.ts";
import { dropNote, locate, openNotesIndex, putNote, queryNotes, refresh, type NotesIndex } from "./notes.index.ts";
import { decisionToBrain, itemToTask, notesWithItems, promoteNote, summaryOf, syncNote } from "./notes.links.ts";
import { NOTE_ID_RE, projectOf } from "./notes.paths.ts";
import { createNote, projectsOnDisk, readNote, restoreNote, restoreVersion, saveNote, statOf, trashedIn, trashNote, trashOf, versionsOf, type Loc } from "./notes.store.ts";
import { NOTES_PAGE_DEFAULT, type Note, type NotesVerbs } from "./notes.types.ts";

// The notes verbs of the host, the only writer of note files. The index (notes.db) follows every write at once and the files that
// changed outside (another editor) on each list, search and lookup miss. A ticker moves item tasks and their boxes in step.

export interface NotesDeps {
  log: (line: string) => void;
  /** The tasks database; null when the task system is off (the item verbs then answer 503). */
  tasks: Database | null;
  now?: () => number;
  /** Test seams: the index and the tick interval. */
  index?: NotesIndex;
  everyMs?: number;
}

const UNAVAILABLE = 503;
const NOTE_VERBS = ["notes.list", "notes.get", "notes.create", "notes.update", "notes.trash", "notes.restore", "notes.versions", "notes.version.restore", "notes.image",
  "notes.item.task", "notes.decision.brain", "notes.summarise", "notes.promote"] as const satisfies readonly (keyof NotesVerbs)[];

/** Starts the notes verbs and the item-task ticker; `dispose` stops the ticker. When the index cannot open every verb is 503. */
export function startNotes(d: NotesDeps): { handlers: HostHandlers; dispose(): void; tick(): number } {
  let ix: NotesIndex;
  try {
    ix = d.index ?? openNotesIndex();
  } catch (err) {
    const why = `notes unavailable: ${(err as Error).message}`;
    d.log(`notes: the notes are off, the host runs without them (${why})`);
    const down = () => { throw new CliError(why, UNAVAILABLE, "server"); };
    return { handlers: Object.fromEntries(NOTE_VERBS.map((v) => [v, down])) as HostHandlers, dispose: () => undefined, tick: () => 0 };
  }
  const now = d.now ?? Date.now;
  /** The index is rebuilt from the files when it is empty or its file was lost; afterwards `refresh` is a cheap stat scan. */
  const fresh = () => void refresh(ix, d.log);
  fresh();

  const where = (id: unknown): Loc & { id: string } => {
    if (typeof id !== "string" || !NOTE_ID_RE.test(id)) throw new CliError(`no note ${String(id).slice(0, 20)}`, 1, "not_found");
    let at = locate(ix, id);
    if (!at) { fresh(); at = locate(ix, id); }
    if (!at) throw new CliError(`no note ${id}`, 1, "not_found");
    return { ...at, id };
  };
  const read = (id: unknown): { loc: Loc; note: Note } => {
    const loc = where(id);
    try {
      return { loc, note: readNote(loc) };
    } catch (err) {
      if (err instanceof CliError && err.reason === "not_found") { dropNote(ix, loc.id); throw new CliError(`no note ${loc.id}`, 1, "not_found"); }
      throw err;
    }
  };
  const indexed = (n: Note): Note => (putNote(ix, n, statOf({ project: n.project, file: n.path })), n);
  const linkDeps = () => {
    if (!d.tasks) throw new CliError("the task system is off", UNAVAILABLE, "server");
    return { db: d.tasks, now };
  };
  /** Moves the item tasks of a just-written note in step with its boxes, then returns the note as it is on disk. */
  const afterWrite = (n: Note): Note => {
    indexed(n);
    if (!d.tasks) return n;
    const loc = { project: n.project, file: n.path };
    return syncNote({ db: d.tasks, now }, loc, n, d.log) ? indexed(readNote(loc)) : n;
  };

  const tick = (): number => {
    if (!d.tasks) return 0;
    let moved = 0;
    for (const id of notesWithItems(d.tasks)) {
      try {
        const loc = locate(ix, id);
        if (!loc) continue;
        moved += syncNote({ db: d.tasks, now }, loc, readNote(loc), d.log);
      } catch (err) {
        d.log(`notes: item sync of note ${id} failed: ${(err as Error).message}`);
      }
    }
    return moved;
  };
  const timer = setInterval(() => { try { fresh(); sweepStaging(now()); tick(); } catch (err) { d.log(`notes: tick failed: ${(err as Error).message}`); } }, d.everyMs ?? TASKS_TICK_MS);
  timer.unref();

  const verbs: { [V in keyof NotesVerbs]: (a: NotesVerbs[V]["args"]) => NotesVerbs[V]["result"] | Promise<NotesVerbs[V]["result"]> } = {
    "notes.list": (a) => {
      const args = a ?? {};
      if (args.project !== undefined) projectOf(args.project);
      if (args.trashed) {
        const all = (args.project ? [args.project] : projectsOnDisk()).flatMap((p) => trashOf(p).map(({ body: _body, etag: _etag, ...meta }) => meta));
        const items = all.slice(args.offset ?? 0, (args.offset ?? 0) + (args.limit ?? NOTES_PAGE_DEFAULT));
        return { items, total: all.length, search: null };
      }
      fresh();
      return queryNotes(ix, args);
    },
    "notes.get": (a) => ({ note: read(a?.id).note }),
    "notes.create": (a) => ({ note: indexed(createNote({ ...a, by: cleanAuthor(a?.by) }, new Date(now()))) }),
    "notes.update": (a) => {
      const { loc } = read(a?.id);
      return { note: afterWrite(saveNote(loc, { title: a.title, body: a.body, tags: a.tags, pinned: a.pinned }, { etag: a.etag, now: now(), by: cleanAuthor(a.by) })) };
    },
    "notes.trash": (a) => {
      const { loc, note } = read(a?.id);
      trashNote(loc, note.id);
      dropNote(ix, note.id);
      return { ok: true };
    },
    "notes.restore": (a) => {
      if (typeof a?.id !== "string") throw new CliError("id must be a note id");
      const project = trashedIn(a.id);
      if (!project) throw new CliError(`no trashed note ${a.id.slice(0, 20)}`, 1, "not_found");
      return { note: indexed(restoreNote(project, a.id)) };
    },
    "notes.versions": (a) => {
      const { loc, note } = read(a?.id);
      return { items: versionsOf(loc.project, note.id) };
    },
    "notes.version.restore": (a) => {
      if (!Number.isSafeInteger(a?.ts) || a.ts < 0) throw new CliError("ts must be a version time from notes.versions");
      const { loc, note } = read(a.id);
      return { note: afterWrite(restoreVersion(loc, note.id, a.ts, { etag: a.etag, now: now(), by: cleanAuthor(a.by) })) };
    },
    "notes.image": (a) => storeStaged(a?.staged, a?.project),
    "notes.item.task": (a) => {
      const { loc, note } = read(a?.id);
      if (typeof a.key !== "string") throw new CliError("key must be a checklist key");
      const task = itemToTask(linkDeps(), loc, note, a.key, typeof a.cwd === "string" && a.cwd.startsWith("/") ? a.cwd : appDir(), a.by);
      indexed(readNote(loc));
      return { task };
    },
    "notes.decision.brain": (a) => decisionToBrain(read(a?.id).note, String(a.key)),
    "notes.summarise": (a) => summaryOf(read(a?.id).note),
    "notes.promote": (a) => {
      if (a.kind !== "research" && a.kind !== "plan") throw new CliError('kind must be "research" or "plan"');
      return promoteNote(linkDeps(), read(a.id).note, { kind: a.kind, cwd: a.cwd }, d.log);
    },
  };
  return { handlers: verbs as HostHandlers, dispose: () => clearInterval(timer), tick };
}
