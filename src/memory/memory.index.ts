import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { projectKeyOf } from "../host/pins.ts";
import { isBusy, remove } from "../search/search.index.ts";
import { searchWords } from "../search/search.types.ts";
import { idOf, type Held, type KnownFile, type MemoryFound, type MemoryQuery, type MemorySource, type Piece } from "./memory.types.ts";

// memory.db: a search index over project documents and tasks, never the truth. Delete it and it is built again.

const FILE_MODE = 0o600;
/** The writer never waits longer for another dashboard's write. */
const BUSY_MS = 50;
/** A tool call asks from its own process, where no page waits. */
const ASK_BUSY_MS = 1000;
const VERSION = 2;
/** A match in the title counts this many times one in the text. */
const TITLE_WEIGHT = 5;
/** Words of one query that are looked for. */
const WORDS_MAX = 32;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS items (
    id INTEGER PRIMARY KEY, source TEXT NOT NULL, project TEXT NOT NULL, cwd TEXT, ref TEXT NOT NULL, title TEXT NOT NULL,
    text TEXT NOT NULL, at INTEGER NOT NULL, state TEXT, hash TEXT NOT NULL)`,
  "CREATE INDEX IF NOT EXISTS items_of ON items(project, source, ref)",
  `CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(title, text, content='items', content_rowid='id', prefix='2 3', tokenize='unicode61 remove_diacritics 2')`,
  `CREATE TRIGGER IF NOT EXISTS items_in AFTER INSERT ON items BEGIN
    INSERT INTO items_fts (rowid, title, text) VALUES (new.id, new.title, new.text); END`,
  `CREATE TRIGGER IF NOT EXISTS items_out AFTER DELETE ON items BEGIN
    INSERT INTO items_fts (items_fts, rowid, title, text) VALUES ('delete', old.id, old.title, old.text); END`,
  `CREATE TABLE IF NOT EXISTS files (
    project TEXT NOT NULL, path TEXT NOT NULL, mtime INTEGER NOT NULL, size INTEGER NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (project, path))`,
  "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
];
/** The `meta` row saying everything was read once. */
const READ_MARK = "read";

export const memoryDbPath = (): string => join(appDir(), "memory.db");

/** The project of a folder as memory.db names it, for the writer and every reader. */
export function memoryKey(folder: string): string {
  const key = projectKeyOf(folder);
  // These file systems ignore letter case, and the same folder arrives spelled both ways.
  return process.platform === "darwin" || process.platform === "win32" ? key.toLowerCase() : key;
}

const versionOf = (db: Database): number => db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;

function openWriter(path: string): Database {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  try {
    chmodSync(path, FILE_MODE);
    db.run(`PRAGMA busy_timeout = ${BUSY_MS}`);
    db.run("PRAGMA journal_mode = WAL");
    db.run("PRAGMA synchronous = OFF"); // as chats.db: no page waits for the disk, a broken index is only built again
    db.run("PRAGMA secure_delete = ON"); // a removed project's words don't stay in freed pages
    const at = versionOf(db);
    if (at !== VERSION && at !== 0) throw new Error(`memory.db is version ${at}, this app writes ${VERSION}`);
    if (at === 0) {
      db.transaction(() => {
        for (const sql of SCHEMA) db.run(sql);
        db.run(`PRAGMA user_version = ${VERSION}`);
      }).immediate();
    }
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

export class MemoryIndex {
  private constructor(readonly path: string, private readonly db: Database) {}

  /**
   * The writer's index; one that is broken, or of another version, is thrown away and starts empty. Null while another process
   * holds the file: try next time.
   */
  static open(path = memoryDbPath(), log: (line: string) => void = () => undefined): MemoryIndex | null {
    assertTestWriteSafe(path);
    try {
      try {
        return new MemoryIndex(path, openWriter(path));
      } catch (err) {
        if (isBusy(err)) throw err;
        log(`memory: the index was unreadable (${(err as Error).message}); reading documents and tasks again`);
        remove(path);
        return new MemoryIndex(path, openWriter(path));
      }
    } catch (err) {
      if (isBusy(err)) return null;
      throw new Error(`open ${path}: ${(err as Error).message}`, { cause: err });
    }
  }

  /** The index only to ask it, never created or changed: null when there is none or it can't be read now. */
  static openExisting(path = memoryDbPath(), log: (line: string) => void = () => undefined): MemoryIndex | null {
    if (!existsSync(path)) return null;
    let db: Database | undefined;
    try {
      db = new Database(path, { readwrite: true }); // a WAL database can't always be read through a read-only handle
      db.run(`PRAGMA busy_timeout = ${ASK_BUSY_MS}`);
      db.run("PRAGMA query_only = ON");
      const at = versionOf(db);
      if (at !== VERSION) throw new Error(`memory.db is version ${at}, this app reads ${VERSION}`);
      return new MemoryIndex(path, db);
    } catch (err) {
      db?.close();
      log(`memory: ${path} was not read (${(err as Error).message})`);
      return null;
    }
  }

  close(): void { this.db.close(); }

  /** One immediate transaction; false (nothing changed) while another process writes: try next time. */
  private write(what: string, change: () => void): boolean {
    try {
      this.db.transaction(change).immediate();
      return true;
    } catch (err) {
      if (isBusy(err)) return false;
      throw new Error(`memory.db: ${what}: ${(err as Error).message}`, { cause: err });
    }
  }

  private put(source: MemorySource, project: string, ref: string, pieces: readonly Piece[]): void {
    this.db.run("DELETE FROM items WHERE project = ? AND source = ? AND ref = ?", [project, source, ref]);
    const add = this.db.query("INSERT INTO items (source, project, cwd, ref, title, text, at, state, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    for (const p of pieces) add.run(source, project, p.cwd, ref, p.title, p.text, p.at, p.state, p.hash);
  }

  /** The pieces of one document, in place of those it had. */
  replaceFile(file: KnownFile, pieces: readonly Piece[]): boolean {
    return this.write(`replace file ${file.path} of ${file.project}`, () => {
      this.put("document", file.project, file.path, pieces);
      this.db.run("INSERT OR REPLACE INTO files (project, path, mtime, size, hash) VALUES (?, ?, ?, ?, ?)", [file.project, file.path, file.mtime, file.size, file.hash]);
    });
  }

  forgetFile(project: string, path: string): boolean {
    return this.write(`forget file ${path} of ${project}`, () => {
      this.put("document", project, path, []);
      this.db.run("DELETE FROM files WHERE project = ? AND path = ?", [project, path]);
    });
  }

  /** The pieces of one task, in place of those it had; none forgets it. */
  replaceTask(project: string, ref: string, pieces: readonly Piece[]): boolean {
    return this.write(`replace task ${ref} of ${project}`, () => this.put("task", project, ref, pieces));
  }

  removeProject(project: string): boolean {
    const removed = this.write(`remove project ${project}`, () => {
      const gone = this.db.run("DELETE FROM items WHERE project = ?", [project]).changes;
      this.db.run("DELETE FROM files WHERE project = ?", [project]);
      // FTS5 keeps deleted words until its segments are merged into one.
      if (gone) this.db.run("INSERT INTO items_fts (items_fts) VALUES ('optimize')");
    });
    // The words also stay in the WAL file until it is emptied; while another process reads it, a later checkpoint does that.
    if (removed) {
      try {
        this.db.run("PRAGMA wal_checkpoint(TRUNCATE)");
      } catch (err) {
        if (!isBusy(err)) throw new Error(`memory.db: checkpoint after removing ${project}: ${(err as Error).message}`, { cause: err });
      }
    }
    return removed;
  }

  /** Records that everything was read once; false while another process writes. */
  markRead(): boolean {
    return this.write("mark the first full pass", () => {
      this.db.run("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", [READ_MARK, new Date().toISOString()]);
    });
  }

  /** Whether a full pass ever finished for this file; without it a missing hit is no proof. */
  isRead(): boolean {
    return this.db.query("SELECT 1 FROM meta WHERE key = ?").get(READ_MARK) !== null;
  }

  held(): Held {
    const out: Held = { projects: new Set(), files: new Map(), tasks: new Map() };
    for (const r of this.db.query<{ project: string }, []>("SELECT project FROM items UNION SELECT project FROM files").all()) out.projects.add(r.project);
    const rows = this.db.query<{ project: string; source: MemorySource; ref: string; n: number; hash: string }, []>(
      "SELECT project, source, ref, count(*) AS n, min(hash) AS hash FROM items GROUP BY project, source, ref",
    ).all();
    for (const r of rows) {
      if (r.source === "task") out.tasks.set(idOf(r.project, r.ref), `${r.hash}:${r.n}`);
      else out.files.set(idOf(r.project, r.ref), r.n);
    }
    return out;
  }

  /** The refs of the tasks held for a project. */
  taskRefs(project: string): string[] {
    return this.db.query<{ ref: string }, [string]>("SELECT DISTINCT ref FROM items WHERE project = ? AND source = 'task'").all(project).map((r) => r.ref);
  }

  files(project: string): KnownFile[] {
    return this.db.query<KnownFile, [string]>("SELECT project, path, mtime, size, hash FROM files WHERE project = ?").all(project);
  }

  /** Pieces held, of one project or of all. */
  count(project?: string): number {
    return this.db.query<{ n: number }, [string | null]>("SELECT count(*) AS n FROM items WHERE ?1 IS NULL OR project = ?1").get(project ?? null)!.n;
  }

  /** The best matching pieces of the allowed projects, best first. */
  find({ words, projects, sources, limit, match: needs = "all" }: MemoryQuery): MemoryFound[] {
    // Only letters and digits are left, each word quoted: nothing typed is FTS5 syntax.
    const asked = searchWords(words.join(" ").normalize("NFC")).slice(0, WORDS_MAX);
    if (!asked.length || !projects.length || !sources.length || limit < 1) return [];
    // With "any", bm25 counts a rare word far more than one most pieces hold.
    const match = asked.map((w) => `"${w}"*`).join(needs === "any" ? " OR " : " AND ");
    const rows = this.db.query<Omit<MemoryFound, "rank">, [string, string, string, number]>(
      `SELECT i.id, i.source, i.project, i.cwd, i.ref, i.title, i.text, i.at, i.state, i.hash
       FROM items_fts JOIN items i ON i.id = items_fts.rowid
       WHERE items_fts MATCH ?1 AND i.project IN (SELECT value FROM json_each(?2)) AND i.source IN (SELECT value FROM json_each(?3))
       ORDER BY bm25(items_fts, ${TITLE_WEIGHT}, 1), i.at DESC LIMIT ?4`,
    ).all(match, JSON.stringify(projects), JSON.stringify(sources), limit);
    return rows.map((r, i) => ({ ...r, rank: i + 1 }));
  }
}
