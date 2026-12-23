import { Database } from "bun:sqlite";
import { chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { ensurePeersDir } from "./peers.identity.ts";

// Local store of manager-to-manager chat: contacts, threads, members, messages, outbox, meta. Own file (0600), not data.db.

const SCHEMA = `
CREATE TABLE IF NOT EXISTS contacts (
  device_id TEXT PRIMARY KEY, name TEXT NOT NULL, sign_pub TEXT NOT NULL, box_pub TEXT NOT NULL,
  trust TEXT NOT NULL DEFAULT 'contact', blocked INTEGER NOT NULL DEFAULT 0, relay TEXT,
  dir_json TEXT, last_seen INTEGER);
CREATE TABLE IF NOT EXISTS threads (
  id TEXT PRIMARY KEY, title TEXT, auto_turns INTEGER NOT NULL DEFAULT 0, needs_owner_at INTEGER, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS members (
  thread_id TEXT NOT NULL REFERENCES threads(id), handle TEXT NOT NULL, PRIMARY KEY (thread_id, handle));
CREATE TABLE IF NOT EXISTS messages (
  id TEXT NOT NULL, thread_id TEXT NOT NULL, from_device TEXT NOT NULL, body TEXT NOT NULL,
  at INTEGER NOT NULL, read_at INTEGER, PRIMARY KEY (from_device, id));
CREATE INDEX IF NOT EXISTS messages_thread ON messages(thread_id, at);
CREATE TABLE IF NOT EXISTS outbox (
  id TEXT NOT NULL, to_device TEXT NOT NULL, envelope TEXT NOT NULL, created_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (id, to_device));
CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY, secret TEXT NOT NULL, trust TEXT NOT NULL DEFAULT 'contact', expires_at INTEGER NOT NULL, used_at INTEGER);
CREATE TABLE IF NOT EXISTS work (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, from_device TEXT NOT NULL, msg_id TEXT NOT NULL,
  target TEXT, thread_id TEXT, at INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS work_open ON work(done, kind);
CREATE TABLE IF NOT EXISTS rate (key TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS rate_key ON rate(key, at);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS review (
  from_device TEXT NOT NULL, msg_id TEXT NOT NULL, thread_id TEXT NOT NULL, target TEXT NOT NULL, to_handle TEXT,
  state TEXT NOT NULL, at INTEGER NOT NULL, expires_at INTEGER NOT NULL, decided_at INTEGER, decided_by TEXT, PRIMARY KEY (from_device, msg_id));
CREATE INDEX IF NOT EXISTS review_state ON review(state, at);
CREATE TABLE IF NOT EXISTS review_approvals (
  thread_id TEXT NOT NULL, device TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (thread_id, device));
CREATE TABLE IF NOT EXISTS audit (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, device TEXT, thread TEXT, msg TEXT, detail TEXT);
CREATE INDEX IF NOT EXISTS audit_at ON audit(at);
CREATE TABLE IF NOT EXISTS delivery (
  msg_id TEXT NOT NULL, to_device TEXT NOT NULL, state TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (msg_id, to_device));
`;

export const peersDbPath = (dir = appDir()): string => join(dir, "peers", "peers.db");

/** Opens (and on first use creates) the peers database under `dir`: WAL, file mode 0600, tables made with IF NOT EXISTS. */
export function openPeersDb(dir = appDir()): Database {
  const path = peersDbPath(dir);
  assertTestWriteSafe(path);
  ensurePeersDir(dir);
  const fresh = !existsSync(path);
  const db = new Database(path, { create: true });
  if (fresh) chmodSync(path, 0o600);
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA foreign_keys = ON");
  db.exec(SCHEMA);
  addMissingColumns(db);
  keyOutboxByDevice(db);
  return db;
}

const outboxKeyedById = (db: Database): boolean =>
  (db.query("PRAGMA table_info(outbox)").all() as { name: string; pk: number }[]).some((c) => c.name === "to_device" && c.pk === 0);

/**
 * An older database keys the outbox by message id alone, so a thread message queued for two devices kept only one copy. This
 * rebuilds it keyed by (id, device), keeping every row; it runs once, inside one write transaction (a second process finds it done).
 */
export function keyOutboxByDevice(db: Database): void {
  if (!outboxKeyedById(db)) return;
  db.transaction(() => {
    if (!outboxKeyedById(db)) return;
    db.run(`CREATE TABLE outbox_keyed (
      id TEXT NOT NULL, to_device TEXT NOT NULL, envelope TEXT NOT NULL, created_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (id, to_device))`);
    db.run("INSERT INTO outbox_keyed (id, to_device, envelope, created_at, tries) SELECT id, to_device, envelope, created_at, tries FROM outbox");
    db.run("DROP TABLE outbox");
    db.run("ALTER TABLE outbox_keyed RENAME TO outbox");
  }).immediate();
}

/** Columns added after the first release. contacts: state ('active' or 'pending'), perms (JSON, empty = the trust's defaults), via (introducer), muted_until; threads: mute and review marks; review: ask (what the friend asks for, one line), desk (how the automatic reply went) and held (why it waits although messages go straight to the manager). */
const ADDED_COLUMNS: readonly [string, readonly [string, string][]][] = [
  ["review", [["ask", "TEXT"], ["desk", "TEXT"], ["held", "TEXT"]]],
  ["contacts", [["state", "TEXT NOT NULL DEFAULT 'active'"], ["perms", "TEXT"], ["via", "TEXT"], ["muted_until", "INTEGER"]]],
  ["review_approvals", [["target", "TEXT"]]],
  ["threads", [["muted_until", "INTEGER"], ["approved_at", "INTEGER"], ["rejected_at", "INTEGER"]]],
  ["delivery", [["reason", "TEXT"]]],
];

/**
 * Adds the newer columns an older database lacks; running it again changes nothing. Safe when another process opens the same
 * old database at once: if it added a column between our read and our ALTER, that one "duplicate column name" is the goal reached, not a failure.
 */
export function addMissingColumns(db: Database): void {
  for (const [table, columns] of ADDED_COLUMNS) {
    const have = new Set((db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
    for (const [name, type] of columns) {
      if (have.has(name)) continue;
      try {
        db.run(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
      } catch (err) {
        if (!(err instanceof Error && err.message.toLowerCase().includes("duplicate column name"))) throw err; // anything else is a real failure
      }
    }
  }
}

/**
 * Stores a received message once per (sender, id). False means this id was seen before (a replayed envelope): the caller drops it.
 */
export function recordMessage(db: Database, m: { id: string; thread: string; from: string; body: string; at: number }): boolean {
  const r = db.query("INSERT OR IGNORE INTO messages (id, thread_id, from_device, body, at) VALUES (?, ?, ?, ?, ?)").run(m.id, m.thread, m.from, m.body, m.at);
  return r.changes === 1;
}
