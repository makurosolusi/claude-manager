import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { filesOf, projectsOnDisk, readNote, statOf } from "./notes.store.ts";
import { notesRoot, NOTES_DIR_MODE } from "./notes.paths.ts";
import { NOTES_PAGE_DEFAULT, NOTES_PAGE_MAX, type Note, type NoteAuthorKind, type NoteMeta, type NotesListArgs, type NotesPage } from "./notes.types.ts";

// notes.db: a search index over the note files, never the truth. It is rebuilt from the files at any time (delete it, or `rebuild`).
// Search uses FTS5 when this SQLite has it (detected by creating the table) and a LIKE scan otherwise.

export interface NotesIndex {
  db: Database;
  /** True when the FTS5 table exists, so `q` is a full-text match. */
  fts: boolean;
}

export const notesDbPath = (): string => join(notesRoot(), "notes.db");

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY, project TEXT NOT NULL, path TEXT NOT NULL, title TEXT NOT NULL, tags TEXT NOT NULL, body TEXT NOT NULL,
    pinned INTEGER NOT NULL, template TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL, mtime INTEGER NOT NULL, size INTEGER NOT NULL,
    created_by TEXT, updated_by TEXT);
  CREATE UNIQUE INDEX IF NOT EXISTS notes_file ON notes(project, path);
  CREATE INDEX IF NOT EXISTS notes_order ON notes(pinned DESC, updated DESC);`;

/** An index from before authors gets the author columns and is emptied, so the next refresh reads every file again. */
function addAuthorColumns(db: Database): void {
  const cols = db.query<{ name: string }, []>("PRAGMA table_info(notes)").all().map((c) => c.name);
  if (cols.includes("created_by")) return;
  db.transaction(() => {
    db.run("ALTER TABLE notes ADD COLUMN created_by TEXT");
    db.run("ALTER TABLE notes ADD COLUMN updated_by TEXT");
    db.run("DELETE FROM notes");
  })();
}

/** Opens (and creates) the index. `fts: false` skips FTS5, for tests and for a SQLite without it. */
export function openNotesIndex(opts: { path?: string; fts?: boolean } = {}): NotesIndex {
  const path = opts.path ?? notesDbPath();
  mkdirSync(notesRoot(), { recursive: true, mode: NOTES_DIR_MODE });
  const db = new Database(path);
  db.run("PRAGMA journal_mode = WAL");
  db.run(SCHEMA);
  addAuthorColumns(db);
  let fts = false;
  if (opts.fts !== false) {
    try {
      db.run("CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(title, body, tags, id UNINDEXED)");
      fts = true;
    } catch (err) {
      if (!/fts5/i.test((err as Error).message)) throw new Error(`open notes index: ${(err as Error).message}`, { cause: err });
    }
  }
  return { db, fts };
}

/** Adds or replaces the row of `n` (and its FTS row). */
export function putNote(ix: NotesIndex, n: Note, st: { mtime: number; size: number }): void {
  ix.db.transaction(() => {
    const tags = n.tags.join(" ");
    ix.db.run(`INSERT INTO notes (id, project, path, title, tags, body, pinned, template, created, updated, mtime, size, created_by, updated_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET project = excluded.project, path = excluded.path, title = excluded.title, tags = excluded.tags, body = excluded.body,
      pinned = excluded.pinned, template = excluded.template, created = excluded.created, updated = excluded.updated, mtime = excluded.mtime, size = excluded.size,
      created_by = excluded.created_by, updated_by = excluded.updated_by`,
    [n.id, n.project, n.path, n.title, tags, n.body, n.pinned ? 1 : 0, n.template, n.created, n.updated, st.mtime, st.size, n.createdBy ?? null, n.updatedBy ?? null]);
    if (ix.fts) {
      ix.db.run("DELETE FROM notes_fts WHERE id = ?", [n.id]);
      ix.db.run("INSERT INTO notes_fts (title, body, tags, id) VALUES (?,?,?,?)", [n.title, n.body, tags, n.id]);
    }
  })();
}

/** Drops a note from the index. */
export function dropNote(ix: NotesIndex, id: string): void {
  ix.db.run("DELETE FROM notes WHERE id = ?", [id]);
  if (ix.fts) ix.db.run("DELETE FROM notes_fts WHERE id = ?", [id]);
}

/** Where note `id` is, per the index (call `refresh` first when it may be stale); null when unknown. */
export const locate = (ix: NotesIndex, id: string): { project: string; file: string } | null =>
  ix.db.query<{ project: string; file: string }, [string]>("SELECT project, path AS file FROM notes WHERE id = ?").get(id);

/** Reads the notes folders and brings the index in line: new or changed files are read, vanished ones dropped. Returns how many were read. */
export function refresh(ix: NotesIndex, log: (line: string) => void = () => undefined): number {
  const seen = new Set<string>();
  let read = 0;
  for (const project of projectsOnDisk()) {
    for (const file of filesOf(project)) {
      try {
        const st = statOf({ project, file });
        const row = ix.db.query<{ id: string; mtime: number; size: number }, [string, string]>("SELECT id, mtime, size FROM notes WHERE project = ? AND path = ?").get(project, file);
        if (row) seen.add(row.id);
        if (row && row.mtime === st.mtime && row.size === st.size) continue;
        const n = readNote({ project, file });
        // The same id in two files (a copied note): the first one indexed stays; the copy is skipped, not renumbered.
        const at = locate(ix, n.id);
        if (at && (at.project !== project || at.file !== file) && seen.has(n.id)) { log(`notes: ${project}/${file} repeats the id of ${at.project}/${at.file}; skipped`); continue; }
        putNote(ix, n, st);
        seen.add(n.id);
        read++;
      } catch (err) {
        log(`notes: ${project}/${file} not indexed: ${(err as Error).message}`);
      }
    }
  }
  for (const { id } of ix.db.query<{ id: string }, []>("SELECT id FROM notes").all()) if (!seen.has(id)) dropNote(ix, id);
  return read;
}

/** Empties the index and reads every file again. */
export function rebuild(ix: NotesIndex, log?: (line: string) => void): number {
  ix.db.run("DELETE FROM notes");
  if (ix.fts) ix.db.run("DELETE FROM notes_fts");
  return refresh(ix, log);
}

/** `a b` to `"a"* "b"*`: every word a prefix, all required; "" when nothing searchable is left. */
const ftsQuery = (q: string): string => (q.match(/[\p{L}\p{N}_]+/gu) ?? []).map((w) => `"${w}"*`).join(" ");
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** The body characters a list row carries as `excerpt` (the preview and the first-line title fallback). */
export const NOTE_EXCERPT_CHARS = 200;
const COLS = `n.id, n.project, n.path, n.title, n.tags, n.pinned, n.template, n.created, n.updated, n.created_by, n.updated_by, substr(n.body, 1, ${NOTE_EXCERPT_CHARS}) AS excerpt`;
type Row = Omit<NoteMeta, "tags" | "pinned" | "createdBy" | "updatedBy" | "excerpt"> & { excerpt: string; tags: string; pinned: number; created_by: string | null; updated_by: string | null };
const metaOf = ({ created_by, updated_by, excerpt, ...r }: Row): NoteMeta => ({
  ...r, ...(excerpt ? { excerpt } : {}), tags: r.tags ? r.tags.split(" ") : [], pinned: r.pinned === 1, ...(created_by ? { createdBy: created_by } : {}), ...(updated_by ? { updatedBy: updated_by } : {}),
});

/** The SQL of a quick author filter on createdBy (notes.author.ts `authorKind`). */
const KIND_SQL: Readonly<Record<NoteAuthorKind, string>> = {
  me: "(n.created_by = 'owner' OR n.created_by LIKE 'owner %' OR n.created_by LIKE 'device:%')",
  managers: "n.created_by LIKE 'manager:%'",
  workers: "n.created_by LIKE 'worker:%'",
};

/** Filtered, paged note list: project, tag, pinned, author kind (`by`), one author, and `q` (FTS5 or LIKE). Pinned first, then newest. */
export function queryNotes(ix: NotesIndex, a: NotesListArgs): NotesPage {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (a.project) { where.push("n.project = ?"); args.push(a.project); }
  const authors = ix.db.query<{ a: string }, (string | number)[]>(`SELECT DISTINCT n.created_by AS a FROM notes n WHERE n.created_by IS NOT NULL ${a.project ? "AND n.project = ?" : ""} ORDER BY a`)
    .all(...args).map((r) => r.a);
  if (a.by && Object.hasOwn(KIND_SQL, a.by)) where.push(KIND_SQL[a.by]);
  if (a.author) { where.push("(n.created_by = ? OR n.created_by LIKE ? ESCAPE '\\')"); args.push(a.author, `${likeEscape(a.author)} %`); }
  if (a.pinned !== undefined) { where.push("n.pinned = ?"); args.push(a.pinned ? 1 : 0); }
  if (a.tag) { where.push("(' ' || n.tags || ' ') LIKE ? ESCAPE '\\'"); args.push(`% ${likeEscape(a.tag.toLowerCase())} %`); }
  const q = a.q?.trim();
  let search: NotesPage["search"] = null;
  if (q) {
    if (ix.fts) {
      search = "fts5";
      const m = ftsQuery(q);
      where.push(m ? "n.id IN (SELECT id FROM notes_fts WHERE notes_fts MATCH ?)" : "0 = ?");
      args.push(m || 1);
    } else {
      search = "like";
      const like = `%${likeEscape(q)}%`;
      where.push("(n.title LIKE ? ESCAPE '\\' OR n.body LIKE ? ESCAPE '\\' OR n.tags LIKE ? ESCAPE '\\')");
      args.push(like, like, like);
    }
  }
  const cond = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const total = ix.db.query<{ n: number }, (string | number)[]>(`SELECT COUNT(*) AS n FROM notes n ${cond}`).get(...args)!.n;
  const limit = Math.min(Math.max(a.limit ?? NOTES_PAGE_DEFAULT, 1), NOTES_PAGE_MAX);
  const offset = Math.max(a.offset ?? 0, 0);
  const rows = ix.db.query<Row, (string | number)[]>(`SELECT ${COLS} FROM notes n ${cond} ORDER BY n.pinned DESC, n.updated DESC, n.id LIMIT ? OFFSET ?`).all(...args, limit, offset);
  return { items: rows.map(metaOf), total, search, authors };
}
