import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";

/** Latest `user_version` of nodes.db. */
export const NODES_SCHEMA_VERSION = 1;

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
  id TEXT PRIMARY KEY, node TEXT NOT NULL, rowid INTEGER, kind TEXT NOT NULL, title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '', refs TEXT NOT NULL DEFAULT '[]', createdAt INTEGER NOT NULL,
  receivedAt INTEGER NOT NULL, ackedAt INTEGER
);
CREATE INDEX IF NOT EXISTS inbox_node_acked ON inbox (node, ackedAt);
CREATE TABLE IF NOT EXISTS sends (node TEXT NOT NULL, at INTEGER NOT NULL);
`;

/** Opens nodes.db (owner-only, WAL), creates the schema and the instanceId on first open; refuses a newer schema. */
export function openNodesDb(path = join(nodesDir(), "nodes.db")): Database {
  assertTestWriteSafe(path);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  chmodSync(dirname(path), 0o700);
  const db = new Database(path, { create: true, strict: true });
  chmodSync(path, 0o600);
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA busy_timeout = 5000");
  const current = db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
  if (current > NODES_SCHEMA_VERSION) {
    db.close();
    throw new CliError(`nodes.db schema v${current} is newer than this claude-manager (v${NODES_SCHEMA_VERSION}); upgrade the binary`);
  }
  db.transaction(() => {
    db.run(SCHEMA);
    db.run("INSERT OR IGNORE INTO meta (key, value) VALUES ('instanceId', ?)", [Bun.randomUUIDv7()]);
    db.run(`PRAGMA user_version = ${NODES_SCHEMA_VERSION}`);
  })();
  return db;
}
