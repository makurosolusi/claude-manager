import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { IDEA_KEEP_DELETED_DAYS, IDEA_TEXT_MAX, type Idea, type IdeaList, type IdeaPicture } from "./ideas.types.ts";

// The owner's unsent ideas: `<appDir>/ideas/ideas.db` plus content-addressed pictures in `ideas/pictures/<sha256>`. The
// dashboard is the only writer. Its own file, not data.db: data.db is rebuilt from transcripts, and these cannot be rebuilt.

export const ideasDir = () => join(appDir(), "ideas");
export const ideasDbPath = () => join(ideasDir(), "ideas.db");
export const picturesDir = () => join(ideasDir(), "pictures");
export const picturePath = (sha: string) => join(picturesDir(), sha);

const DAY_MS = 24 * 60 * 60 * 1000;
/** A picture file no row names is kept this long before it is removed. */
const UNNAMED_KEEP_MS = DAY_MS;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS ideas (
  id TEXT PRIMARY KEY, project TEXT NOT NULL, text TEXT NOT NULL, pos INTEGER NOT NULL, rev INTEGER NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, discussed_at INTEGER, sent_uuid TEXT, deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS ideas_project ON ideas(project, pos);
CREATE TABLE IF NOT EXISTS idea_pictures (
  idea_id TEXT NOT NULL, idx INTEGER NOT NULL, sha TEXT NOT NULL, mime TEXT NOT NULL, name TEXT, thumb TEXT, bytes INTEGER NOT NULL,
  PRIMARY KEY (idea_id, idx)
);
`;

interface Row { id: string; project: string; text: string; pos: number; rev: number; created_at: number; updated_at: number; discussed_at: number | null; sent_uuid: string | null; deleted_at: number | null }
interface PictureRow { sha: string; mime: string; name: string | null; thumb: string | null; bytes: number }

/** A checked picture with its content, ready to be kept. */
export interface NewPicture { sha: string; mime: string; name?: string; thumb?: string; content: Uint8Array }

/** The stored idea differs from what the writer expected. */
export class IdeaConflict extends CliError {
  constructor(message: string, readonly idea: Idea) {
    super(message, 1, "conflict");
  }
}

const open = new Map<string, Database>();

/** The store's database (owner-only folder and file, WAL), created and purged on first use and kept open per path. */
export function ideasDb(): Database {
  const path = ideasDbPath();
  const known = open.get(path);
  if (known) return known;
  assertTestWriteSafe(path);
  mkdirSync(ideasDir(), { recursive: true, mode: 0o700 });
  const db = new Database(path, { create: true, strict: true });
  chmodSync(path, 0o600);
  db.run("PRAGMA busy_timeout = 5000");
  db.run("PRAGMA journal_mode = WAL");
  db.run(SCHEMA);
  for (const f of [`${path}-wal`, `${path}-shm`]) if (existsSync(f)) chmodSync(f, 0o600);
  open.set(path, db);
  purgeSafely(db);
  return db;
}

function ideaOf(r: Row, db: Database): Idea {
  const pictures = db.query<PictureRow, [string]>("SELECT sha, mime, name, thumb, bytes FROM idea_pictures WHERE idea_id = ? ORDER BY idx").all(r.id)
    .map((p): IdeaPicture => ({ sha: p.sha, mime: p.mime, bytes: p.bytes, ...(p.name ? { name: p.name } : {}), ...(p.thumb ? { thumb: p.thumb } : {}) }));
  return { id: r.id, project: r.project, text: r.text, pos: r.pos, rev: r.rev, createdAt: r.created_at, updatedAt: r.updated_at, discussedAt: r.discussed_at, sentUuid: r.sent_uuid, deletedAt: r.deleted_at, pictures };
}

const rowOf = (id: string, db: Database) => db.query<Row, [string]>("SELECT * FROM ideas WHERE id = ?").get(id);

export function getIdea(id: string, db = ideasDb()): Idea {
  const row = rowOf(id, db);
  if (!row) throw new CliError(`idea ${id} not found`, 1, "not_found");
  return ideaOf(row, db);
}

/** One project's ideas: open in the owner's order, discussed and deleted newest first. */
export function listIdeas(project: string, db = ideasDb()): IdeaList {
  const rows = db.query<Row, [string]>("SELECT * FROM ideas WHERE project = ? ORDER BY pos, created_at").all(project);
  const ideas = (list: Row[]) => list.map((r) => ideaOf(r, db));
  return {
    open: ideas(rows.filter((r) => r.deleted_at === null && r.discussed_at === null)),
    discussed: ideas(rows.filter((r) => r.deleted_at === null && r.discussed_at !== null).sort((a, b) => b.discussed_at! - a.discussed_at!)),
    deleted: ideas(rows.filter((r) => r.deleted_at !== null).sort((a, b) => b.deleted_at! - a.deleted_at!)),
  };
}

function checkContent(text: string, pictures: number): void {
  if (text.length > IDEA_TEXT_MAX) throw new CliError(`text: at most ${IDEA_TEXT_MAX} characters`, 1, "invalid");
  if (!text.trim() && !pictures) throw new CliError("an idea needs text or a picture", 1, "invalid");
}

/** Writes the picture's file unless it is there already (tmp file + rename, owner-only). */
function keepFile(p: NewPicture): void {
  const path = picturePath(p.sha);
  if (existsSync(path)) return;
  assertTestWriteSafe(path);
  mkdirSync(picturesDir(), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, p.content, { mode: 0o600 });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`ideas: cannot store picture ${p.sha}: ${(err as Error).message}`, { cause: err });
  }
}

function putPictures(id: string, pictures: readonly NewPicture[], db: Database): void {
  db.run("DELETE FROM idea_pictures WHERE idea_id = ?", [id]);
  pictures.forEach((p, idx) => {
    keepFile(p);
    db.run("INSERT INTO idea_pictures (idea_id, idx, sha, mime, name, thumb, bytes) VALUES (?, ?, ?, ?, ?, ?, ?)", [id, idx, p.sha, p.mime, p.name ?? null, p.thumb ?? null, p.content.byteLength]);
  });
}

const lastPos = (project: string, db: Database): number =>
  db.query<{ pos: number }, [string]>("SELECT COALESCE(MAX(pos), -1) AS pos FROM ideas WHERE project = ?").get(project)!.pos + 1;

/** Keeps a new idea, last in its project. The same request again changes nothing (`created: false`). */
export function createIdea(o: { id: string; project: string; text: string; pictures: readonly NewPicture[] }, now = Date.now(), db = ideasDb()): { idea: Idea; created: boolean } {
  checkContent(o.text, o.pictures.length);
  return db.transaction(() => {
    if (rowOf(o.id, db)) {
      const idea = getIdea(o.id, db);
      const same = idea.text === o.text && idea.project === o.project && idea.discussedAt === null && idea.deletedAt === null &&
        idea.pictures.map((p) => p.sha).join() === o.pictures.map((p) => p.sha).join();
      if (!same) throw new IdeaConflict(`idea ${o.id} is already saved with other content`, idea);
      return { idea, created: false };
    }
    db.run("INSERT INTO ideas (id, project, text, pos, rev, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)", [o.id, o.project, o.text, lastPos(o.project, db), now, now]);
    putPictures(o.id, o.pictures, db);
    return { idea: getIdea(o.id, db), created: true };
  }).immediate();
}

export interface IdeaChange {
  text?: string;
  pictures?: readonly NewPicture[];
  /** The `rev` the writer read; required with `text` or `pictures`. */
  rev?: number;
  after?: string | null;
  project?: string;
  discussed?: boolean;
  sentUuid?: string;
  restore?: boolean;
}

/** Puts `id` right after `after` (null = first) among the ideas of its project. */
function reorder(id: string, project: string, after: string | null, db: Database): void {
  const ids = db.query<{ id: string }, [string, string]>("SELECT id FROM ideas WHERE project = ? AND id <> ? ORDER BY pos, created_at").all(project, id).map((r) => r.id);
  const at = after === null ? 0 : ids.indexOf(after) + 1;
  if (after !== null && at === 0) throw new CliError(`after: no idea ${after} in this project`, 1, "invalid");
  ids.splice(at, 0, id);
  ids.forEach((each, pos) => db.run("UPDATE ideas SET pos = ? WHERE id = ?", [pos, each]));
}

/** Applies `c` to one idea, all or nothing. */
export function updateIdea(id: string, c: IdeaChange, now = Date.now(), db = ideasDb()): Idea {
  return db.transaction(() => {
    const was = getIdea(id, db);
    if (c.text !== undefined || c.pictures !== undefined) {
      if (c.rev !== was.rev) throw new IdeaConflict(`idea ${id} changed since it was read`, was);
      checkContent(c.text ?? was.text, c.pictures?.length ?? was.pictures.length);
      db.run("UPDATE ideas SET text = ?, rev = rev + 1 WHERE id = ?", [c.text ?? was.text, id]);
      if (c.pictures) putPictures(id, c.pictures, db);
    }
    const project = c.project ?? was.project;
    if (project !== was.project) db.run("UPDATE ideas SET project = ?, pos = ? WHERE id = ?", [project, lastPos(project, db), id]);
    if (c.after !== undefined) reorder(id, project, c.after, db);
    if (c.discussed === true) db.run("UPDATE ideas SET discussed_at = COALESCE(discussed_at, ?) WHERE id = ?", [now, id]);
    if (c.discussed === false) db.run("UPDATE ideas SET discussed_at = NULL, sent_uuid = NULL WHERE id = ?", [id]);
    if (c.sentUuid !== undefined) db.run("UPDATE ideas SET sent_uuid = ? WHERE id = ?", [c.sentUuid, id]);
    if (c.restore) db.run("UPDATE ideas SET deleted_at = NULL WHERE id = ?", [id]);
    db.run("UPDATE ideas SET updated_at = ? WHERE id = ?", [now, id]);
    return getIdea(id, db);
  }).immediate();
}

/** Moves an idea to Deleted, then purges what has expired. */
export function deleteIdea(id: string, now = Date.now(), db = ideasDb()): Idea {
  getIdea(id, db);
  db.run("UPDATE ideas SET deleted_at = COALESCE(deleted_at, ?), updated_at = ? WHERE id = ?", [now, now, id]);
  const idea = getIdea(id, db);
  purgeSafely(db, now);
  return idea;
}

/** Removes ideas deleted more than IDEA_KEEP_DELETED_DAYS ago, then picture files no row names that are over a day old. */
export function purgeIdeas(now = Date.now(), db = ideasDb()): void {
  const before = now - IDEA_KEEP_DELETED_DAYS * DAY_MS;
  db.transaction(() => {
    db.run("DELETE FROM idea_pictures WHERE idea_id IN (SELECT id FROM ideas WHERE deleted_at < ?)", [before]);
    db.run("DELETE FROM ideas WHERE deleted_at < ?", [before]);
  }).immediate();
  if (!existsSync(picturesDir())) return;
  const named = new Set(db.query<{ sha: string }, []>("SELECT sha FROM idea_pictures").all().map((r) => r.sha));
  for (const name of readdirSync(picturesDir())) {
    const file = join(picturesDir(), name);
    if (!named.has(name) && now - statSync(file).mtimeMs > UNNAMED_KEEP_MS) rmSync(file, { force: true });
  }
}

/** A purge that fails must not fail the read, save or delete it rides on: it is logged and runs again next time. */
function purgeSafely(db: Database, now = Date.now()): void {
  try {
    purgeIdeas(now, db);
  } catch (err) {
    console.error(`ideas: purge failed: ${(err as Error).message}`);
  }
}
