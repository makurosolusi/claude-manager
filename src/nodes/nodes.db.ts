import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";

/** Latest `user_version` of nodes.db. */
export const NODES_SCHEMA_VERSION = 3;

/** Directory holding node state (nodes.db, role file). */
export const nodesDir = () => join(appDir(), "nodes");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS outbox (
  rowid INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT UNIQUE NOT NULL, v INTEGER NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '', refs TEXT NOT NULL DEFAULT '[]',
  managerId TEXT, project TEXT, createdAt INTEGER NOT NULL, escalatedAt INTEGER
);
CREATE TABLE IF NOT EXISTS followers (
  principalId TEXT PRIMARY KEY, ackedRowid INTEGER NOT NULL DEFAULT 0, lastSeenAt INTEGER
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS nodes (
  name TEXT PRIMARY KEY, alias TEXT, addedAt INTEGER NOT NULL, instanceId TEXT,
  cursor INTEGER NOT NULL DEFAULT 0, nodeVersion TEXT, protocol INTEGER,
  state TEXT NOT NULL DEFAULT 'new', lastSeenAt INTEGER, lastError TEXT
);
CREATE TABLE IF NOT EXISTS inbox (
  id TEXT NOT NULL, node TEXT NOT NULL, rowid INTEGER, kind TEXT NOT NULL, title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '', refs TEXT NOT NULL DEFAULT '[]', createdAt INTEGER NOT NULL,
  receivedAt INTEGER NOT NULL, ackedAt INTEGER,
  PRIMARY KEY (node, id)
);
CREATE INDEX IF NOT EXISTS inbox_node_acked ON inbox (node, ackedAt);
CREATE TABLE IF NOT EXISTS sends (node TEXT NOT NULL, at INTEGER NOT NULL);
-- v3: the host keeps a laptop→remote dashboard tunnel per remote. A side table (not nodes columns) so v2 rows need no
-- rewrite; localPort is UNIQUE so two adds racing for the same free port cannot both keep it. pid = the last ssh child, for orphan cleanup.
CREATE TABLE IF NOT EXISTS remotes (
  node TEXT PRIMARY KEY, localPort INTEGER NOT NULL UNIQUE, remotePort INTEGER NOT NULL,
  tunnelOn INTEGER NOT NULL DEFAULT 1, pid INTEGER, addedAt INTEGER NOT NULL, localhostNames INTEGER NOT NULL DEFAULT 0, label TEXT
);
-- Port forwards of a remote (one ssh -L each). No user_version bump: the table is new in the same unreleased schema; a LEFT JOIN with remotes keeps forwards of a node that has no tunnel row.
CREATE TABLE IF NOT EXISTS forwards (
  node TEXT NOT NULL, localPort INTEGER NOT NULL UNIQUE, remoteHost TEXT NOT NULL DEFAULT '127.0.0.1', remotePort INTEGER NOT NULL,
  label TEXT, pid INTEGER, addedAt INTEGER NOT NULL, PRIMARY KEY (node, localPort)
);
-- Two-way manager messaging. No user_version bump: everything is additive (new tables, nullable or defaulted columns), so an older binary still opens the file.
-- threads/replies: laptop side (one row per report thread with its loop-guard counter; replies a laptop manager or the owner sent back).
CREATE TABLE IF NOT EXISTS threads (
  node TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', nodeManagerId TEXT, nodeLabel TEXT, laptopManagerId TEXT,
  autoTurns INTEGER NOT NULL DEFAULT 0, needsOwnerAt INTEGER, createdAt INTEGER NOT NULL, lastAt INTEGER NOT NULL,
  PRIMARY KEY (node, id)
);
CREATE TABLE IF NOT EXISTS replies (
  id TEXT PRIMARY KEY, node TEXT NOT NULL, thread TEXT NOT NULL, nodeManagerId TEXT, fromLabel TEXT NOT NULL DEFAULT '',
  machine TEXT NOT NULL DEFAULT '', text TEXT NOT NULL, byOwner INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL
);
-- inbound: node side (replies from the laptop; the laptop's reply id makes a retried ssh idempotent).
CREATE TABLE IF NOT EXISTS inbound (
  id TEXT PRIMARY KEY, thread TEXT NOT NULL, managerId TEXT, fromLabel TEXT NOT NULL DEFAULT '', machine TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '', text TEXT NOT NULL, receivedAt INTEGER NOT NULL, readAt INTEGER
);
-- wakes: both sides; the wake gate's batch, rate and dedupe state, so a host restart keeps it.
CREATE TABLE IF NOT EXISTS wakes (
  peer TEXT NOT NULL, target TEXT NOT NULL, pending TEXT NOT NULL DEFAULT '[]', firstPendingAt INTEGER, lastWakeAt INTEGER,
  recent TEXT NOT NULL DEFAULT '{}', PRIMARY KEY (peer, target)
);
`;

/** Opens nodes.db (owner-only, WAL), creates the schema and the instanceId on first open; refuses a newer schema. */
export function openNodesDb(path = join(nodesDir(), "nodes.db")): Database {
  assertTestWriteSafe(path);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  chmodSync(dirname(path), 0o700);
  const db = new Database(path, { create: true, strict: true });
  chmodSync(path, 0o600);
  // busy_timeout first: switching to WAL and the schema write both contend with other nodes processes.
  db.run("PRAGMA busy_timeout = 5000");
  db.run("PRAGMA journal_mode = WAL");
  const current = db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
  if (current > NODES_SCHEMA_VERSION) {
    db.close();
    throw new CliError(`nodes.db schema v${current} is newer than this claude-manager (v${NODES_SCHEMA_VERSION}); upgrade the binary`);
  }
  immediate(db, () => {
    // Re-read inside the write lock: another process may have migrated while this one waited.
    const v = db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
    if (v === 1) migrateInboxKey(db);
    db.run(SCHEMA);
    addRemoteNameColumns(db);
    addOutboxTgColumn(db);
    addSenderColumns(db);
    addThreadColumns(db);
    addForwardPausedColumn(db);
    db.run("INSERT OR IGNORE INTO meta (key, value) VALUES ('instanceId', ?)", [Bun.randomUUIDv7()]);
    db.run(`PRAGMA user_version = ${NODES_SCHEMA_VERSION}`);
  });
  return db;
}

/** Runs `fn` in a BEGIN IMMEDIATE transaction: the write lock is taken up front and waits out busy_timeout, so concurrent writers queue instead of failing with "database is locked". */
export function immediate<T>(db: Database, fn: () => T): T {
  return db.transaction(fn).immediate();
}

/**
 * remotes.localhostNames and remotes.label came after v3's remotes table (same unreleased schema, no version bump). label = the remote's
 * <label>.localhost name, unique on this laptop and kept across restarts; localhostNames = the remote accepted that label (`nodes label`).
 * Added to a table that lacks them with 0/NULL, so an existing remote keeps the 127.0.0.1 address until its next tunnel up.
 */
function addRemoteNameColumns(db: Database): void {
  const cols = db.query<{ name: string }, []>("PRAGMA table_info(remotes)").all();
  if (!cols.some((c) => c.name === "localhostNames")) db.run("ALTER TABLE remotes ADD COLUMN localhostNames INTEGER NOT NULL DEFAULT 0");
  if (!cols.some((c) => c.name === "label")) db.run("ALTER TABLE remotes ADD COLUMN label TEXT");
  db.run("CREATE UNIQUE INDEX IF NOT EXISTS remotes_label ON remotes (label)");
}

/**
 * outbox.tgSentAt: when this node sent the row to the owner's Telegram itself (laptop offline). outbox.tg: news handed to a
 * principal's Central ("central", then "taken"), outbox.tgTo: which one; followers.central: that principal said it speaks
 * (nodes.news.ts). inbox.tookAt, on the principal: when it filed a handed-over row (nodes.inbox.ts). Added only
 * when missing and without a user_version bump, so an older binary still opens the file (its `SELECT *` ignores extra columns).
 */
function addOutboxTgColumn(db: Database): void {
  const has = (table: string) => new Set(db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all().map((c) => c.name));
  const outbox = has("outbox");
  if (!outbox.has("tgSentAt")) db.run("ALTER TABLE outbox ADD COLUMN tgSentAt INTEGER");
  if (!outbox.has("tg")) db.run("ALTER TABLE outbox ADD COLUMN tg TEXT");
  if (!outbox.has("tgTo")) db.run("ALTER TABLE outbox ADD COLUMN tgTo TEXT");
  if (!has("followers").has("central")) db.run("ALTER TABLE followers ADD COLUMN central INTEGER");
  if (!has("inbox").has("tookAt")) db.run("ALTER TABLE inbox ADD COLUMN tookAt INTEGER");
}

/**
 * Who wrote a report: outbox.label on a node (its manager's permanent label), and on the laptop the inbox's managerId,
 * label and project as the node sent them. Same rule as tgSentAt: added when missing, no user_version bump, NULL for old rows.
 */
function addSenderColumns(db: Database): void {
  const has = (table: string) => new Set(db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all().map((c) => c.name));
  if (!has("outbox").has("label")) db.run("ALTER TABLE outbox ADD COLUMN label TEXT");
  const inbox = has("inbox");
  for (const col of ["managerId", "label", "project"]) if (!inbox.has(col)) db.run(`ALTER TABLE inbox ADD COLUMN ${col} TEXT`);
}

/**
 * Thread id on reports (outbox.thread on a node, inbox.thread on the laptop) and the laptop's per-node loop-guard counter
 * (nodes.autoTurns, nodes.needsOwnerAt). Added only when missing (SQLite has no ADD COLUMN IF NOT EXISTS), NULL/0 for old rows.
 * The inbox index is made here, after its column exists.
 */
function addThreadColumns(db: Database): void {
  const has = (table: string) => new Set(db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all().map((c) => c.name));
  if (!has("outbox").has("thread")) db.run("ALTER TABLE outbox ADD COLUMN thread TEXT");
  if (!has("inbox").has("thread")) db.run("ALTER TABLE inbox ADD COLUMN thread TEXT");
  const nodes = has("nodes");
  if (!nodes.has("autoTurns")) db.run("ALTER TABLE nodes ADD COLUMN autoTurns INTEGER NOT NULL DEFAULT 0");
  if (!nodes.has("needsOwnerAt")) db.run("ALTER TABLE nodes ADD COLUMN needsOwnerAt INTEGER");
  db.run("CREATE INDEX IF NOT EXISTS inbox_node_thread ON inbox (node, thread)");
}

/**
 * forwards.paused: a paused forward keeps its row but runs no listener and no ssh. Added only when missing (SQLite has no
 * ADD COLUMN IF NOT EXISTS), default 0 so every forward stored before keeps running; no user_version bump, an older binary ignores it.
 */
function addForwardPausedColumn(db: Database): void {
  const cols = db.query<{ name: string }, []>("PRAGMA table_info(forwards)").all();
  if (!cols.some((c) => c.name === "paused")) db.run("ALTER TABLE forwards ADD COLUMN paused INTEGER NOT NULL DEFAULT 0");
}

/** v1 keyed the laptop inbox by id alone, so one node could pre-claim another's ids; v2 keys it by (node, id). */
function migrateInboxKey(db: Database): void {
  const old = db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'inbox'").get();
  if (!old) return;
  db.run("DROP TABLE IF EXISTS inbox_v1");
  db.run("ALTER TABLE inbox RENAME TO inbox_v1");
  db.run("DROP INDEX IF EXISTS inbox_node_acked");
  db.run(SCHEMA);
  db.run("INSERT OR IGNORE INTO inbox (id, node, rowid, kind, title, body, refs, createdAt, receivedAt, ackedAt) SELECT id, node, rowid, kind, title, body, refs, createdAt, receivedAt, ackedAt FROM inbox_v1");
  db.run("DROP TABLE inbox_v1");
}

/** The laptop's own principal id, created once. Lives here, not in nodes.laptop.ts, whose imports would cycle through the host. */
export function principalId(db: Database): string {
  db.run("INSERT OR IGNORE INTO meta (key, value) VALUES ('principalId', ?)", [Bun.randomUUIDv7()]);
  return db.query<{ value: string }, []>("SELECT value FROM meta WHERE key='principalId'").get()!.value;
}
