import type { Database } from "bun:sqlite";
import { existsSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

// The tables of the people chat and their version. An older layout is not converted: without messages the tables are made anew; with
// messages the database and its files are moved aside and a new one is started. What was moved aside goes with the next chat the owner
// deletes, or after 7 days (people.prune.ts).

/** Bump with every change of SCHEMA. The first test versions had no number (0). */
export const LAYOUT = 1;

const SCHEMA = `
CREATE TABLE chats (
  device TEXT PRIMARY KEY, name TEXT, nickname TEXT, muted INTEGER NOT NULL DEFAULT 0, keep INTEGER NOT NULL DEFAULT 0);
CREATE TABLE messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, device TEXT NOT NULL, mine INTEGER NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL,
  arrived INTEGER NOT NULL, n INTEGER NOT NULL DEFAULT 0, late INTEGER NOT NULL DEFAULT 0, client TEXT, weak INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '', re TEXT, file TEXT, state TEXT,
  told TEXT NOT NULL DEFAULT '', read_at INTEGER, quiet INTEGER NOT NULL DEFAULT 0, gone INTEGER NOT NULL DEFAULT 0, UNIQUE (device, mine, id), UNIQUE (device, client));
CREATE INDEX messages_chat ON messages(device, gone, seq);
CREATE INDEX messages_file ON messages(file) WHERE file IS NOT NULL;
CREATE TABLE files (
  id TEXT PRIMARY KEY, device TEXT, mine INTEGER NOT NULL, wire TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL,
  key TEXT, chunks INTEGER NOT NULL, have BLOB NOT NULL, sent BLOB NOT NULL, thumb TEXT, picture TEXT, state TEXT NOT NULL, at INTEGER NOT NULL,
  report INTEGER NOT NULL DEFAULT 0, resends INTEGER NOT NULL DEFAULT 0, UNIQUE (device, mine, wire));
CREATE TABLE out (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, device TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, body TEXT, envelope TEXT,
  seals INTEGER NOT NULL DEFAULT 0, tries INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL DEFAULT 0, sent_at INTEGER, UNIQUE (device, id));
CREATE TABLE own_prekeys (
  device TEXT NOT NULL, kind TEXT NOT NULL, id INTEGER NOT NULL, pub TEXT NOT NULL, priv TEXT NOT NULL,
  made_at INTEGER NOT NULL, offered_at INTEGER NOT NULL, retired INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (device, kind, id));
CREATE TABLE peer_prekeys (
  device TEXT NOT NULL, kind TEXT NOT NULL, id INTEGER NOT NULL, pub TEXT NOT NULL, spent INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (device, kind, id));
CREATE TABLE hello (
  device TEXT PRIMARY KEY, own_at INTEGER, said_at INTEGER, waiting_since INTEGER, peer_at INTEGER, fresh_at INTEGER, caps TEXT, clock INTEGER NOT NULL DEFAULT 0,
  owes INTEGER NOT NULL DEFAULT 0, repeats INTEGER NOT NULL DEFAULT 0, repeats_from INTEGER NOT NULL DEFAULT 0, renews INTEGER NOT NULL DEFAULT 0, renews_from INTEGER NOT NULL DEFAULT 0);
CREATE TABLE refused_hellos (seq INTEGER PRIMARY KEY AUTOINCREMENT, device TEXT NOT NULL, at INTEGER NOT NULL, UNIQUE (device, at));
CREATE TABLE sent (at INTEGER NOT NULL, kind TEXT NOT NULL);
CREATE INDEX sent_at ON sent(at);
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

const layoutOf = (db: Database): number => (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
const tablesOf = (db: Database): string[] => (db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((t) => t.name);
export const inodeOf = (path: string): number | null => statSync(path, { throwIfNoEntry: false })?.ino ?? null;

/**
 * Brings the open database at `path` to LAYOUT. False: open it again, its file was moved aside (by this call, or by another process
 * while this one waited; `inode` is the file's before it was opened). Throws for a database made by a newer version.
 */
export function settleLayout(db: Database, path: string, inode: number | null, log: (line: string) => void): boolean {
  const found = layoutOf(db);
  if (found === LAYOUT) return true;
  if (found > LAYOUT) throw new Error(`layout ${found} is from a newer claude-manager (this one knows ${LAYOUT})`);
  db.run("BEGIN EXCLUSIVE"); // the server and the host may get here together: one settles it, the other sees the result
  try {
    if (inode !== null && inodeOf(path) !== inode) return db.run("ROLLBACK"), false;
    if (layoutOf(db) === LAYOUT) return db.run("COMMIT"), true;
    const tables = tablesOf(db);
    if (tables.includes("messages") && db.query("SELECT 1 FROM messages LIMIT 1").get()) {
      const stamp = `old-${Date.now()}`, files = join(dirname(path), "files");
      if (existsSync(files)) renameSync(files, `${files}.${stamp}`); // first: without rows here they would be swept away
      renameSync(path, `${path}.${stamp}`);
      db.run("ROLLBACK");
      log(`people chat: the database has an older layout, it was moved aside to chat.db.${stamp} and a new one was started`);
      return false;
    }
    for (const t of tables) db.run(`DROP TABLE "${t.replaceAll('"', '""')}"`);
    db.exec(SCHEMA);
    db.run(`PRAGMA user_version = ${LAYOUT}`);
    db.run("COMMIT");
    return true;
  } catch (err) {
    if (db.inTransaction) db.run("ROLLBACK");
    throw err;
  }
}
