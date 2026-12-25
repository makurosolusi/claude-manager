import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { fold } from "./search.line.ts";
import type { Said, SaidState } from "./search.said.ts";
import { searchWords } from "./search.types.ts";

// chats.db: a search index over the transcripts, never the truth. Delete it and it is built again. A row's id is its time, so FTS5
// itself hands out the newest first and a query stops after a page, however many chats there are. `scope` is an indexed token of the
// chat's folder: a search inside one project never walks the others.

const FILE_MODE = 0o600;
/** Ids per millisecond of a message's time. */
const SLOTS = 1000;
/** A page never waits longer for another dashboard's write. */
const BUSY_MS = 50;
/** A tool call asks from its own process, where no page waits. */
const ASK_BUSY_MS = 1000;
const CACHE_KB = 16 * 1024;
/** 3: the owner's messages sent while Claude was working are in. 2: a deleted chat leaves the file completely (`leaving`, `parts.left`). */
const VERSION = 3;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS chats (
    n INTEGER PRIMARY KEY, session TEXT NOT NULL UNIQUE, path TEXT NOT NULL, inode INTEGER NOT NULL, offset INTEGER NOT NULL,
    cwd TEXT, near TEXT, outside INTEGER NOT NULL DEFAULT 0, gone INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS folders (n INTEGER PRIMARY KEY, cwd TEXT NOT NULL UNIQUE);
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS said (
    id INTEGER PRIMARY KEY, chat INTEGER NOT NULL, message TEXT NOT NULL, near TEXT, role TEXT NOT NULL, text TEXT NOT NULL, scope TEXT NOT NULL, part INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS said_chat ON said(chat, id);
  CREATE TABLE IF NOT EXISTS words (w TEXT PRIMARY KEY) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS leaving (w TEXT PRIMARY KEY) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS parts (n INTEGER PRIMARY KEY, messages INTEGER NOT NULL DEFAULT 0, left INTEGER NOT NULL DEFAULT 0);`;

/** Messages per full-text table: tidying one up takes as long as it is big, and the pages wait for it. */
const PART_MESSAGES = 100_000;
const partTable = (n: number): string => `said_fts_${n}`;
/** Narrows a match to those folders; inside the match, so the others are never walked. */
const scopeMatch = (scopes: readonly string[]): string => ` AND scope : (${scopes.join(" OR ")})`;

export interface ChatRow { n: number; session: string; path: string; inode: number; offset: number; cwd: string | null; near: string | null; outside: number }
export interface Found { id: number; message: string; near: string | null; role: "user" | "assistant"; text: string; session: string; path: string; cwd: string | null; /** How well it matches; lower is better. */ tier: number }

export const chatsDbPath = (): string => join(appDir(), "chats.db");
export const remove = (path: string): void => { for (const tail of ["", "-wal", "-shm"]) rmSync(`${path}${tail}`, { force: true }); };

function open(path: string): Database {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  try {
    chmodSync(path, FILE_MODE);
    db.run("PRAGMA journal_mode = WAL");
    db.run("PRAGMA synchronous = OFF"); // waiting for the disk held the pages up to 0.2 s; after a power cut a broken index is only built again
    db.run("PRAGMA secure_delete = ON"); // always: merging the full-text tables frees pages with words of chats deleted only later
    db.run(`PRAGMA busy_timeout = ${BUSY_MS}`);
    db.run(`PRAGMA cache_size = -${CACHE_KB}`);
    const at = db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
    if (at !== VERSION && at !== 0) throw new Error(`chats.db is version ${at}, this app writes ${VERSION}`);
    db.run(SCHEMA);
    db.run(`PRAGMA user_version = ${VERSION}`);
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

const code = (err: unknown): string => String((err as { code?: unknown }).code ?? "");
/** Another process holds the file: nothing is broken, try later. */
export const isBusy = (err: unknown): boolean => /SQLITE_(BUSY|LOCKED)/.test(code(err));

/** FTS5 keeps its own index of word starts this long; of longer ones it would read every message of every such word, so those go by `words`. */
const PREFIX_MAX = 3;
/** Words a longer start may stand for, the shortest first. */
const EXPAND = 100;
/** Newest messages looked through for the words standing together before older ones are asked for. */
const LOOK_BACK = 100;
/** Pages of the index tidied up per call of `merge`; FTS5's own way does it inside a save, which then takes too long. */
const MERGE_PAGES = 30;

const LONG_WORD = new RegExp(`[\\p{L}\\p{N}]{${PREFIX_MAX + 1},40}`, "gu");
const longWords = (text: string): string[] => fold(text).match(LONG_WORD) ?? [];
/** Words remembered as already in the table. */
const KNOWN_MAX = 100_000;
/** Words of deleted chats looked up per step. */
const SWEEP_WORDS = 200;

export class ChatIndex {
  private readonly known = new Set<string>();
  /** The clearing `known` was gathered after. */
  private swept: string | null = null;
  private constructor(readonly path: string, private db: Database) {}

  /** Opens the index; one that is broken, or written by another version, is thrown away and starts empty. */
  static open(path = chatsDbPath(), log: (line: string) => void = () => undefined): ChatIndex {
    assertTestWriteSafe(path);
    try {
      return new ChatIndex(path, open(path));
    } catch (err) {
      if (isBusy(err)) throw new Error(`open ${path}: ${(err as Error).message}`, { cause: err });
      log(`chat search: the index was unreadable (${(err as Error).message}); reading the chats again`);
      remove(path);
      return new ChatIndex(path, open(path));
    }
  }

  /** The index as it is, only to ask it: null when there is none; one that can't be read throws and is left alone. */
  static openExisting(path = chatsDbPath()): ChatIndex | null {
    if (!existsSync(path)) return null;
    const db = new Database(path, { readwrite: true }); // a WAL database can't always be read through a read-only handle
    try {
      db.run("PRAGMA query_only = ON");
      db.run(`PRAGMA busy_timeout = ${ASK_BUSY_MS}`);
      const at = db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
      if (at !== VERSION) throw new Error(`chats.db is version ${at}, this app reads ${VERSION}`);
      return new ChatIndex(path, db);
    } catch (err) {
      db.close();
      throw new Error(`open ${path}: ${(err as Error).message}`, { cause: err });
    }
  }

  /** Throws the index away and starts empty. */
  reset(): void {
    this.db.close();
    remove(this.path);
    this.known.clear();
    this.db = open(this.path);
  }

  close(): void { this.db.close(); }

  /** True once every chat was read at least once. */
  get complete(): boolean { return this.db.query("SELECT 1 FROM meta WHERE key = 'complete'").get() !== null; }
  setComplete(): void { this.db.run("INSERT OR IGNORE INTO meta (key, value) VALUES ('complete', '1')"); }

  chats(): ChatRow[] { return this.db.query<ChatRow, []>("SELECT n, session, path, inode, offset, cwd, near, outside FROM chats WHERE gone = 0").all(); }

  /** The number of a chat's folder as its search token. */
  private scopeOf(cwd: string): string {
    this.db.run("INSERT OR IGNORE INTO folders (cwd) VALUES (?)", [cwd]);
    return `p${this.db.query<{ n: number }, [string]>("SELECT n FROM folders WHERE cwd = ?").get(cwd)!.n}`;
  }

  private parts(): number[] { return this.db.query<{ n: number }, []>("SELECT n FROM parts ORDER BY n DESC").all().map((p) => p.n); }

  /** The full-text table new messages go into; a full one is followed by the next. */
  private partFor(messages: number): number {
    const now = this.db.query<{ n: number; messages: number }, []>("SELECT n, messages FROM parts ORDER BY n DESC LIMIT 1").get();
    const n = !now || now.messages >= PART_MESSAGES ? (now?.n ?? 0) + 1 : now.n;
    if (n !== now?.n) {
      const t = partTable(n);
      this.db.run(`CREATE VIRTUAL TABLE ${t} USING fts5(text, scope, content='said', content_rowid='id', columnsize=0, prefix='2 3', tokenize='unicode61 remove_diacritics 2')`);
      this.db.run(`INSERT INTO ${t} (${t}, rank) VALUES ('automerge', 0)`); // `merge` does it, a little at a time
    }
    this.db.query("INSERT INTO parts (n, messages) VALUES (?1, ?2) ON CONFLICT (n) DO UPDATE SET messages = messages + ?2").run(n, messages);
    return n;
  }

  /**
   * Saves one step of a chat: what was said, and where the reading stands. False (nothing saved) when another dashboard moved the chat
   * on meanwhile, so nothing is ever in twice.
   */
  add(chat: Pick<ChatRow, "session" | "path" | "inode" | "cwd"> & { from: number }, to: number, state: SaidState, said: readonly Said[]): boolean {
    const save = this.db.transaction(() => {
      const row = this.db.query<{ n: number; offset: number; gone: number; cwd: string | null }, [string]>("SELECT n, offset, gone, cwd FROM chats WHERE session = ?").get(chat.session);
      if (row ? row.gone === 1 || row.offset !== chat.from : chat.from !== 0) return false;
      const n = row?.n ?? Number(this.db.query("INSERT INTO chats (session, path, inode, offset) VALUES (?, ?, ?, 0)").run(chat.session, chat.path, chat.inode).lastInsertRowid);
      this.db.query("UPDATE chats SET offset = ?, cwd = COALESCE(cwd, ?), near = ?, outside = ? WHERE n = ?").run(to, chat.cwd, state.near, state.outside ? 1 : 0, n);
      if (!said.length) return true;
      const swept = this.meta("swept"); // words were taken out, by this dashboard or another one: what is remembered may be wrong
      if (swept !== this.swept) { this.known.clear(); this.swept = swept; }
      const scope = this.scopeOf(row?.cwd ?? chat.cwd ?? ""); // the folder it began in, wherever Claude went since
      const part = this.partFor(said.length);
      const put = this.db.query("INSERT OR IGNORE INTO said (id, chat, message, near, role, text, scope, part) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
      const fresh = this.db.query("INSERT OR IGNORE INTO words (w) VALUES (?)");
      const words = this.db.query(`INSERT INTO ${partTable(part)} (rowid, text, scope) VALUES (?, ?, ?)`);
      for (const s of said) {
        let id = s.ts * SLOTS;
        while (put.run(id, n, s.id, s.near, s.role, s.text, scope, part).changes === 0) id++; // two messages of the same millisecond
        words.run(id, s.text, scope);
        for (const w of longWords(s.text)) if (!this.known.has(w)) { fresh.run(w); this.known.add(w); }
      }
      if (this.known.size > KNOWN_MAX) this.known.clear();
      return true;
    });
    return save.immediate();
  }

  /** Tidies the index a little, so that searching stays fast; true while there is more to do. */
  merge(): boolean {
    const part = this.parts()[0];
    return part !== undefined && this.mergePart(part, MERGE_PAGES);
  }

  private mergePart(part: number, pages: number): boolean {
    const t = partTable(part);
    const changes = () => this.db.query<{ n: number }, []>("SELECT total_changes() AS n").get()!.n;
    const before = changes();
    this.db.run(`INSERT INTO ${t} (${t}, rank) VALUES ('merge', ?)`, [pages]);
    return changes() - before > 1; // FTS5's own sign that it found something to merge
  }

  /** A deleted chat: out of every result at once; `sweep` then takes its words out of the file. */
  drop(session: string): void {
    this.db.transaction(() => {
      this.db.run("UPDATE chats SET gone = 1 WHERE session = ?", [session]);
      this.db.run("INSERT OR IGNORE INTO meta (key, value) VALUES ('unclean', '1')");
    }).immediate();
  }

  /**
   * One short step of taking dropped chats out of the file: their messages (`max` at a time), their words and folder, what the full-text
   * tables still hold of them, and the write-ahead log. True while there is more; a clearing that was cut goes on at the next call.
   */
  sweep(max: number): boolean {
    if (this.meta("unclean") === null) return false;
    const step = this.db.transaction(() => this.clearMessages(max) || this.clearWords() || this.clearParts());
    if (step.immediate()) return true;
    const log = this.db.query<{ busy: number }, []>("PRAGMA wal_checkpoint(TRUNCATE)").get(); // the log holds pages as they were
    if (log?.busy === 0) this.db.run("DELETE FROM meta WHERE key = 'unclean' AND NOT EXISTS (SELECT 1 FROM chats WHERE gone = 1)");
    return false; // busy: another dashboard reads, the next pass tries again
  }

  private meta(key: string): string | null { return this.db.query<{ value: string }, [string]>("SELECT value FROM meta WHERE key = ?").get(key)?.value ?? null; }

  private clearMessages(max: number): boolean {
    const chat = this.db.query<{ n: number }, []>("SELECT n FROM chats WHERE gone = 1 LIMIT 1").get();
    if (!chat) return false;
    const rows = this.db.query<{ id: number; text: string; scope: string; part: number }, [number, number]>("SELECT id, text, scope, part FROM said WHERE chat = ? LIMIT ?").all(chat.n, max);
    const del = this.db.query("DELETE FROM said WHERE id = ?");
    const leaves = this.db.query("INSERT OR IGNORE INTO leaving (w) VALUES (?)");
    for (const r of rows) {
      const t = partTable(r.part);
      this.db.query(`INSERT INTO ${t} (${t}, rowid, text, scope) VALUES ('delete', ?, ?, ?)`).run(r.id, r.text, r.scope);
      del.run(r.id);
      for (const w of new Set(longWords(r.text))) leaves.run(w);
    }
    for (const part of new Set(rows.map((r) => r.part))) this.db.run("UPDATE parts SET left = 1 WHERE n = ?", [part]);
    if (rows.length < max) this.db.run("DELETE FROM chats WHERE n = ?", [chat.n]);
    return true;
  }

  /** The words of the cleared messages that no message holds any more, then the folders no chat is in. */
  private clearWords(): boolean {
    const words = this.db.query<{ w: string }, [number]>("SELECT w FROM leaving LIMIT ?").all(SWEEP_WORDS);
    if (!words.length) return this.db.run("DELETE FROM folders WHERE cwd <> '' AND NOT EXISTS (SELECT 1 FROM chats c WHERE c.cwd = folders.cwd)").changes > 0;
    const parts = this.parts().map((n) => this.db.query(`SELECT 1 FROM ${partTable(n)} WHERE ${partTable(n)} MATCH ? LIMIT 1`));
    const [word, done] = [this.db.query("DELETE FROM words WHERE w = ?"), this.db.query("DELETE FROM leaving WHERE w = ?")];
    for (const { w } of words) {
      if (!parts.some((p) => p.get(`text : "${w}"`))) word.run(w);
      done.run(w);
    }
    this.db.run("INSERT INTO meta (key, value) VALUES ('swept', '1') ON CONFLICT (key) DO UPDATE SET value = value + 1");
    return true;
  }

  /** FTS5 keeps deleted words until the pieces of a table are merged into one: started once per table, then a little at a time. */
  private clearParts(): boolean {
    const part = this.db.query<{ n: number; left: number }, []>("SELECT n, left FROM parts WHERE left > 0 LIMIT 1").get();
    if (!part) return false;
    const begin = part.left === 1;
    const more = this.mergePart(part.n, begin ? -MERGE_PAGES : MERGE_PAGES); // below zero: all pieces, not only when there are many
    this.db.run("UPDATE parts SET left = ? WHERE n = ?", [begin || more ? 2 : 0, part.n]);
    return true;
  }

  /**
   * The newest messages holding every word, best way of matching first; `folder`: only chats of that folder and those inside it;
   * `sessions`: only those chats.
   */
  find(q: string, limit: number, folders?: readonly string[], sessions?: readonly string[]): Found[] {
    const words = searchWords(q);
    if (!words.length) return [];
    let scope = "";
    if (folders) {
      const inside = this.scopesIn(folders);
      if (!inside.length) return [];
      scope = scopeMatch(inside);
    }
    // Inside the match, not after it: the newest hits of all chats would crowd the asked ones out.
    const only = sessions ? " AND rowid IN (SELECT s.id FROM chats c JOIN said s ON s.chat = c.n WHERE c.gone = 0 AND c.session IN (SELECT value FROM json_each(?3)))" : "";
    const own = sessions ? [JSON.stringify(sessions)] : [];
    const parts = this.parts().map((n) => this.db.query<{ id: number }, (string | number)[]>(`SELECT rowid AS id FROM ${partTable(n)} WHERE ${partTable(n)} MATCH ?1${only} ORDER BY rowid DESC LIMIT ?2`));
    const read = this.db.query<Omit<Found, "tier">, [string]>(
      `SELECT s.id, s.message, s.near, s.role, s.text, c.session, c.path, c.cwd FROM json_each(?) f JOIN said s ON s.id = f.value JOIN chats c ON c.n = s.chat WHERE c.gone = 0`);
    const out = new Map<number, Found>();
    const together = fold(words.join(" "));
    const take = (plan: string, max: number, tier: number): number => {
      const ids = parts.flatMap((p) => p.all(`text : (${plan})${scope}`, max, ...own).map((r) => r.id)).sort((a, b) => b - a).slice(0, max);
      const rows = read.all(JSON.stringify(ids));
      for (const r of rows) if (!out.has(r.id)) out.set(r.id, { ...r, tier: words.length > 1 && fold(r.text).includes(together) ? 0 : tier });
      return rows.length;
    };
    const exact = words.map((w) => `"${w}"`).join(" AND ");
    const seen = take(exact, words.length > 1 ? Math.max(LOOK_BACK, limit) : limit, 1);
    // More than was looked through: two words may stand together further back. Of three or more, so many messages hold all only by chance.
    if (words.length === 2 && seen >= LOOK_BACK) take(`"${words.join(" ")}"`, limit, 1);
    if (out.size < limit) take(words.map((w) => this.starting(w)).join(" AND "), limit, 2);
    return [...out.values()].sort((a, b) => a.tier - b.tier || b.id - a.id).slice(0, limit);
  }

  /** The search tokens of the chats' folders that are one of `folders` or inside one. */
  private scopesIn(folders: readonly string[]): string[] {
    return this.db.query<{ n: number }, [string]>(
      "SELECT DISTINCT f.n FROM folders f, json_each(?) r WHERE f.cwd = r.value OR substr(f.cwd, 1, length(r.value) + 1) = r.value || '/'")
      .all(JSON.stringify(folders)).map((f) => `p${f.n}`);
  }

  /** How many messages the chats of these folders hold. */
  count(folders: readonly string[]): number {
    return this.db.query<{ n: number }, [string]>(
      `SELECT count(*) AS n FROM chats c JOIN said s ON s.chat = c.n WHERE c.gone = 0 AND EXISTS (
        SELECT 1 FROM json_each(?) r WHERE c.cwd = r.value OR substr(c.cwd, 1, length(r.value) + 1) = r.value || '/')`).get(JSON.stringify(folders))!.n;
  }

  /** The ids of ALL messages of these folders with a word beginning like one of `starts`, oldest first. */
  holding(starts: readonly string[], folders: readonly string[]): Float64Array {
    const inside = this.scopesIn(folders);
    if (!inside.length || !starts.length) return new Float64Array();
    const match = `text : (${starts.map((w) => this.starting(w)).join(" OR ")})${scopeMatch(inside)}`;
    const left = this.db.query("SELECT 1 FROM chats WHERE gone = 1").get()
      ? " AND rowid NOT IN (SELECT s.id FROM chats c JOIN said s ON s.chat = c.n WHERE c.gone = 1)" : "";
    // As one string per table: a row object for each of a hundred thousand ids costs more than the search itself.
    const lists = this.parts().map((n) => this.db.query<{ ids: string | null }, [string]>(
      `SELECT group_concat(rowid) AS ids FROM ${partTable(n)} WHERE ${partTable(n)} MATCH ?${left}`).get(match)!.ids);
    return Float64Array.from(JSON.parse(`[${lists.filter(Boolean).join(",")}]`) as number[]).sort();
  }

  /** The ids of everything one side said, in any folder: what `holding` found is narrowed by it before any text is read. */
  saidBy(role: Found["role"]): Set<number> {
    const { ids } = this.db.query<{ ids: string | null }, [string]>("SELECT group_concat(id) AS ids FROM said WHERE role = ?").get(role)!;
    return new Set(JSON.parse(`[${ids ?? ""}]`) as number[]);
  }

  /** The messages with these ids that are in chats of these folders, in no particular order. */
  read(ids: readonly number[], folders: readonly string[]): Found[] {
    return this.db.query<Found, [string, string]>(
      `SELECT s.id, s.message, s.near, s.role, s.text, c.session, c.path, c.cwd, 2 AS tier FROM json_each(?1) f JOIN said s ON s.id = f.value
        JOIN chats c ON c.n = s.chat WHERE c.gone = 0 AND s.scope IN (SELECT value FROM json_each(?2))`).all(JSON.stringify(ids), JSON.stringify(this.scopesIn(folders)));
  }

  /** `w` as the start of a word, in FTS5's terms. */
  private starting(w: string): string {
    const start = fold(w);
    if (start.length <= PREFIX_MAX) return `"${w}"*`;
    const all = this.db.query<{ w: string }, [string, string, number]>("SELECT w FROM words WHERE w >= ? AND w < ? ORDER BY length(w) LIMIT ?").all(start, `${start}\u{10FFFF}`, EXPAND);
    return `(${[w, ...all.map((r) => r.w)].map((x) => `"${x}"`).join(" OR ")})`;
  }

  /**
   * The owner's messages in one chat older than the row `before`, newest first: the first `limit` that `show` gives a line for.
   * Read one by one, so a filter looks through the whole chat, not only one page of it.
   */
  mine(session: string, before: number | null, limit: number, show: (text: string) => string | null): { id: number; message: string; line: string }[] {
    const read = this.db.prepare<{ id: number; message: string; text: string }, [string, number]>(
      "SELECT id, message, text FROM said WHERE chat = (SELECT n FROM chats WHERE session = ? AND gone = 0) AND role = 'user' AND id < ? ORDER BY id DESC");
    const out: { id: number; message: string; line: string }[] = [];
    try {
      for (const r of read.iterate(session, before ?? Number.MAX_SAFE_INTEGER)) {
        const line = show(r.text);
        if (line !== null) out.push({ id: r.id, message: r.message, line });
        if (out.length === limit) break;
      }
    } finally {
      read.finalize();
    }
    return out;
  }

  /** The last thing said in a chat. */
  last(session: string): { role: Found["role"]; text: string; ts: number } | null {
    const r = this.db.query<{ role: Found["role"]; text: string; id: number }, [string]>(
      "SELECT role, text, id FROM said WHERE chat = (SELECT n FROM chats WHERE session = ? AND gone = 0) ORDER BY id DESC LIMIT 1").get(session);
    return r && { role: r.role, text: r.text, ts: Math.floor(r.id / SLOTS) };
  }
}

/** The time a found message was said. */
export const timeOf = (f: Pick<Found, "id">): string => new Date(Math.floor(f.id / SLOTS)).toISOString();
