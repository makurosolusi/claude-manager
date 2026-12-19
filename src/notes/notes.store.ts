import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CliError } from "../cli.error.ts";
import { cleanTags, fileNameOf, parseNote, renderNote, type NoteHeader } from "./notes.parse.ts";
import { confine, NOTE_ID_RE, notesRoot, NOTES_DIR_MODE, NOTES_FILE_MODE, projectOf } from "./notes.paths.ts";
import { defaultTitle, templateBody } from "./notes.templates.ts";
import {
  NOTE_BODY_MAX, NOTE_HISTORY_KEEP, NOTE_SNAPSHOT_GAP_MS, NOTE_TITLE_MAX, NOTE_TEMPLATES,
  type Note, type NoteTemplate, type NoteVersion,
} from "./notes.types.ts";

// Note files on disk. Only the host calls these (single writer). Every write is a temp file renamed into place; an `etag`
// (sha256 of the file) given by the caller must still match, else 409. Each overwrite first keeps the old text in
// `.history/<id>/<ms>.md` (at most one per NOTE_SNAPSHOT_GAP_MS, the newest NOTE_HISTORY_KEEP kept). Delete moves to `.trash/<id>.md`.

/** Where a note is: its project folder and its file name in it. */
export interface Loc { project: string; file: string }

const HISTORY = ".history";
const TRASH = ".trash";
const conflict = (msg: string) => new CliError(msg, 1, "conflict");
const missing = (what: string) => new CliError(`no ${what}`, 1, "not_found");

export const etagOf = (text: string): string => new Bun.CryptoHasher("sha256").update(text).digest("hex");
const newId = (): string => crypto.randomUUID().replaceAll("-", "").slice(0, 12);

/** Writes `text` to `abs` through a temp file in the same folder, so a crash leaves the old file whole. */
export function writeAtomic(abs: string, text: string | Uint8Array): void {
  const tmp = join(dirname(abs), `.cm-${crypto.randomUUID().slice(0, 12)}.tmp`);
  try {
    writeFileSync(tmp, text, { flag: "wx", mode: NOTES_FILE_MODE });
    renameSync(tmp, abs);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`write ${abs}: ${(err as Error).message}`, { cause: err });
  }
}

function readText(loc: Loc): string {
  try {
    return readFileSync(confine(loc.project, [loc.file]), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") throw missing(`note file ${loc.file}`);
    throw err;
  }
}

function build(loc: Loc, text: string): Note {
  const p = parseNote(text);
  if (!p) throw new CliError(`${loc.file} is not a note (no front matter)`, 1, "server");
  return { ...p.header, project: loc.project, path: loc.file, body: p.body, etag: etagOf(text) };
}

/** The note at `loc`; 404 when the file is gone, 500 when it has no front matter. */
export const readNote = (loc: Loc): Note => build(loc, readText(loc));

/** The note files of a project folder (names), `.md` only, hidden and temp files left out. */
export function filesOf(project: string): string[] {
  try {
    return readdirSync(confine(project, [], { dirLast: false })).filter((n) => n.endsWith(".md") && !n.startsWith("."));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT" || (err as NodeJS.ErrnoException).code === "ENOTDIR") return [];
    throw new Error(`list notes of ${project}: ${(err as Error).message}`, { cause: err });
  }
}

/** The project folders that exist (names that are valid projects; `notes.db` and strays are skipped). */
export function projectsOnDisk(): string[] {
  try {
    return readdirSync(notesRoot(), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).filter((n) => { try { return !!projectOf(n); } catch { return false; } });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`list note projects: ${(err as Error).message}`, { cause: err });
  }
}

/** mtime and size of a note file, the index's change check. */
export function statOf(loc: Loc): { mtime: number; size: number } {
  const st = statSync(confine(loc.project, [loc.file]));
  return { mtime: Math.floor(st.mtimeMs), size: st.size };
}

function checkFields(title: string, body: string): void {
  if (!title) throw new CliError("title must not be empty");
  if (title.length > NOTE_TITLE_MAX) throw new CliError(`title must be at most ${NOTE_TITLE_MAX} characters`);
  if (body.length > NOTE_BODY_MAX) throw new CliError(`body must be at most ${NOTE_BODY_MAX} characters`);
}

/** `by`: the author (notes.author.ts), from the caller; none = unknown. */
export interface NewNote { project?: string; title?: string; template?: NoteTemplate; body?: string; tags?: string[]; by?: string }

/** Creates the file from a template (or a given body); the file name never replaces an existing one. */
export function createNote(a: NewNote, now: Date): Note {
  const project = projectOf(a.project);
  const template = a.template ?? "none";
  if (!NOTE_TEMPLATES.includes(template)) throw new CliError(`template must be one of ${NOTE_TEMPLATES.join(", ")}`);
  const day = now.toISOString().slice(0, 10);
  const title = (a.title ?? defaultTitle(template, day)).replace(/\s+/g, " ").trim();
  const body = a.body ?? templateBody(template);
  checkFields(title, body);
  const id = newId();
  const header: NoteHeader = { id, title, template, tags: cleanTags(a.tags ?? []), pinned: false, created: now.toISOString(), updated: now.toISOString(), createdBy: a.by, updatedBy: a.by };
  const text = renderNote(header, body);
  confine(project, [], { create: true, dirLast: true });
  for (let n = 0; ; n++) {
    const base = fileNameOf(title, id, now);
    const file = n === 0 ? base : base.replace(/\.md$/, `-${n + 1}.md`);
    try {
      writeFileSync(confine(project, [file]), text, { flag: "wx", mode: NOTES_FILE_MODE });
      return build({ project, file }, text);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST" || n > 99) throw new Error(`create note ${file}: ${(err as Error).message}`, { cause: err });
    }
  }
}

const tsOf = (name: string): number => Number(name.slice(0, -3));

/** The kept versions of a note, newest first. */
export function versionsOf(project: string, id: string): NoteVersion[] {
  const dir = confine(project, [HISTORY, id]);
  try {
    return readdirSync(dir).filter((n) => /^\d+\.md$/.test(n)).map((n) => ({ ts: tsOf(n), bytes: statSync(join(dir, n)).size })).sort((a, b) => b.ts - a.ts);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`list versions of ${id}: ${(err as Error).message}`, { cause: err });
  }
}

/** Keeps `old` as a version when the newest is over the gap (or `force`), then drops the oldest beyond the cap. */
function snapshot(project: string, id: string, old: string, now: number, force: boolean): void {
  const have = versionsOf(project, id);
  if (!force && have[0] && now - have[0].ts < NOTE_SNAPSHOT_GAP_MS) return;
  const dir = confine(project, [HISTORY, id], { create: true, dirLast: true });
  let ts = now;
  while (existsSync(join(dir, `${ts}.md`))) ts++; // same millisecond twice (a forced snapshot beside a timed one)
  writeAtomic(confine(project, [HISTORY, id, `${ts}.md`]), old);
  for (const v of [{ ts, bytes: 0 }, ...have].slice(NOTE_HISTORY_KEEP)) rmSync(join(dir, `${v.ts}.md`), { force: true });
}

export interface NotePatch { title?: string; body?: string; tags?: string[]; pinned?: boolean }

/**
 * Applies `patch` over the note at `loc`: 409 when `etag` is given and stale; the old text goes to history first. `by` becomes
 * updatedBy; without it (a write the host makes itself, such as an item's `(T-n)`) the last editor stays.
 */
export function saveNote(loc: Loc, patch: NotePatch, o: { etag?: string; now: number; force?: boolean; by?: string }): Note {
  const text = readText(loc);
  if (o.etag !== undefined && o.etag !== etagOf(text)) throw conflict(`${loc.file} changed since it was read; reload and try again`);
  const cur = parseNote(text);
  if (!cur) throw new CliError(`${loc.file} is not a note (no front matter)`, 1, "server");
  const title = (patch.title ?? cur.header.title).replace(/\s+/g, " ").trim();
  const body = patch.body ?? cur.body;
  checkFields(title, body);
  const same: NoteHeader = { ...cur.header, title, tags: patch.tags ? cleanTags(patch.tags) : cur.header.tags, pinned: patch.pinned ?? cur.header.pinned };
  if (renderNote(same, body) === text) return build(loc, text); // nothing changed: no write, no new editor, no new time
  const header: NoteHeader = { ...same, updated: new Date(o.now).toISOString() };
  if (o.by) header.updatedBy = o.by;
  const next = renderNote(header, body);
  if (next === text) return build(loc, text);
  snapshot(loc.project, cur.header.id, text, o.now, o.force === true);
  writeAtomic(confine(loc.project, [loc.file]), next);
  return build(loc, next);
}

/** Replaces the note's title, body and tags with those of version `ts` (the current text is kept as a version first). */
export function restoreVersion(loc: Loc, id: string, ts: number, o: { etag?: string; now: number; by?: string }): Note {
  let old: string;
  try {
    old = readFileSync(confine(loc.project, [HISTORY, id, `${ts}.md`]), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") throw missing(`version ${ts} of this note`);
    throw err;
  }
  const v = parseNote(old);
  if (!v) throw new CliError("that version is not a note", 1, "server");
  return saveNote(loc, { title: v.header.title, body: v.body, tags: v.header.tags }, { ...o, force: true });
}

/** Moves the note file to `.trash/<id>.md`. */
export function trashNote(loc: Loc, id: string): void {
  const from = confine(loc.project, [loc.file]);
  const to = confine(loc.project, [TRASH, `${id}.md`], { create: true });
  renameSync(from, to);
}

/** The project whose `.trash/` holds note `id`, or null. */
export function trashedIn(id: string): string | null {
  return projectsOnDisk().find((p) => existsSync(confine(p, [TRASH, `${id}.md`]))) ?? null;
}

/** The trashed notes of a project folder (file, header), newest first by `updated`. */
export function trashOf(project: string): Note[] {
  let names: string[];
  try {
    names = readdirSync(confine(project, [TRASH]));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`list trash of ${project}: ${(err as Error).message}`, { cause: err });
  }
  const notes = names.filter((n) => n.endsWith(".md")).flatMap((n) => {
    const text = readFileSync(confine(project, [TRASH, n]), "utf8");
    return parseNote(text) ? [build({ project, file: n }, text)] : [];
  });
  return notes.sort((a, b) => b.updated.localeCompare(a.updated));
}

/** Moves a trashed note back under a fresh file name (its title and created date) and returns it. */
export function restoreNote(project: string, id: string): Note {
  if (!NOTE_ID_RE.test(id)) throw missing(`note ${id.slice(0, 20)}`);
  const from = confine(project, [TRASH, `${id}.md`]);
  let text: string;
  try {
    text = readFileSync(from, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") throw missing(`trashed note ${id}`);
    throw err;
  }
  const p = parseNote(text);
  if (!p) throw new CliError("the trashed file is not a note", 1, "server");
  const base = fileNameOf(p.header.title, id, new Date(p.header.created || Date.now()));
  let file = base;
  for (let n = 2; existsSync(confine(project, [file])); n++) file = base.replace(/\.md$/, `-${n}.md`);
  mkdirSync(confine(project, [], { dirLast: true }), { recursive: true, mode: NOTES_DIR_MODE });
  renameSync(from, confine(project, [file]));
  return build({ project, file }, text);
}
