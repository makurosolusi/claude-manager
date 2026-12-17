import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { NODES_SCHEMA_VERSION, nodesDir, openNodesDb } from "../src/nodes/nodes.db.ts";

let home: string;
const prev = process.env.CLAUDE_MANAGER_HOME;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "nodes-db-"));
  process.env.CLAUDE_MANAGER_HOME = home;
});
afterEach(() => {
  if (prev === undefined) delete process.env.CLAUDE_MANAGER_HOME;
  else process.env.CLAUDE_MANAGER_HOME = prev;
  rmSync(home, { recursive: true, force: true });
});

const instanceId = (db: Database) => db.query<{ value: string }, []>("SELECT value FROM meta WHERE key='instanceId'").get()!.value;

test("creates schema under <home>/nodes with 0600 file and 0700 dir", () => {
  expect(nodesDir()).toBe(join(home, "nodes"));
  const db = openNodesDb();
  const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
  for (const t of ["outbox", "followers", "meta", "nodes", "inbox", "sends", "remotes"]) expect(tables).toContain(t);
  expect(db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE name='inbox_node_acked'").get()).not.toBeNull();
  expect(db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(NODES_SCHEMA_VERSION);
  expect(statSync(join(home, "nodes", "nodes.db")).mode & 0o777).toBe(0o600);
  expect(statSync(join(home, "nodes")).mode & 0o777).toBe(0o700);
  db.close();
});

test("reopening is idempotent and keeps the instanceId", () => {
  const a = openNodesDb();
  const id = instanceId(a);
  a.close();
  const b = openNodesDb();
  expect(instanceId(b)).toBe(id);
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  b.close();
});

test("outbox rowids never reuse after delete", () => {
  const db = openNodesDb();
  const add = (id: string) => db.run("INSERT INTO outbox (id, v, kind, title, createdAt) VALUES (?, 1, 'done', 't', 1)", [id]);
  add("a");
  db.run("DELETE FROM outbox");
  add("b");
  expect(db.query<{ rowid: number }, []>("SELECT rowid FROM outbox").get()!.rowid).toBe(2);
  db.close();
});

test("refuses a newer user_version", () => {
  openNodesDb().close();
  const raw = new Database(join(home, "nodes", "nodes.db"));
  raw.run(`PRAGMA user_version = ${NODES_SCHEMA_VERSION + 1}`);
  raw.close();
  expect(() => openNodesDb()).toThrow(CliError);
});

test("a v1 inbox keyed by id alone migrates to (node, id) and keeps its rows", () => {
  const path = join(nodesDir(), "nodes.db");
  openNodesDb().close();
  const raw = new Database(path);
  raw.run("DROP TABLE inbox");
  raw.run("DROP INDEX IF EXISTS inbox_node_acked");
  raw.run("CREATE TABLE inbox (id TEXT PRIMARY KEY, node TEXT NOT NULL, rowid INTEGER, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', refs TEXT NOT NULL DEFAULT '[]', createdAt INTEGER NOT NULL, receivedAt INTEGER NOT NULL, ackedAt INTEGER)");
  raw.run("INSERT INTO inbox (id, node, rowid, kind, title, createdAt, receivedAt) VALUES ('x', 'a', 1, 'done', 't', 1, 1)");
  raw.run("PRAGMA user_version = 1");
  raw.close();
  const db = openNodesDb();
  const ins = (node: string) => db.run("INSERT INTO inbox (id, node, kind, title, createdAt, receivedAt) VALUES ('x', ?, 'done', 't', 1, 1)", [node]);
  expect(() => ins("b")).not.toThrow(); // the same id under another node no longer collides
  expect(() => ins("a")).toThrow();
  expect(db.query("SELECT COUNT(*) AS n FROM inbox").get()).toEqual({ n: 2 });
  openNodesDb().close(); // reopening is a no-op
  db.close();
});

test("a v3 remotes table without localhostNames gains it with 0, keeping its rows", () => {
  const path = join(nodesDir(), "nodes.db");
  openNodesDb().close();
  const raw = new Database(path);
  raw.run("DROP TABLE remotes");
  raw.run("CREATE TABLE remotes (node TEXT PRIMARY KEY, localPort INTEGER NOT NULL UNIQUE, remotePort INTEGER NOT NULL, tunnelOn INTEGER NOT NULL DEFAULT 1, pid INTEGER, addedAt INTEGER NOT NULL)");
  raw.run("INSERT INTO remotes (node, localPort, remotePort, addedAt) VALUES ('a', 5858, 5757, 1)");
  raw.close();
  const db = openNodesDb();
  expect(db.query("SELECT node, localhostNames FROM remotes").all()).toEqual([{ node: "a", localhostNames: 0 }]);
  db.close();
  openNodesDb().close(); // a second open does not add it again
});

test("a v2 nodes.db gains the remotes table on open and keeps its nodes", () => {
  const path = join(nodesDir(), "nodes.db");
  openNodesDb().close();
  const raw = new Database(path);
  raw.run("DROP TABLE remotes");
  raw.run("INSERT INTO nodes (name, alias, addedAt) VALUES ('a', 'a1', 1)");
  raw.run("PRAGMA user_version = 2");
  raw.close();
  const db = openNodesDb();
  expect(db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(3);
  db.run("INSERT INTO remotes (node, localPort, remotePort, addedAt) VALUES ('a', 5858, 5757, 1)");
  expect(db.query("SELECT node, tunnelOn, pid FROM remotes").get()).toEqual({ node: "a", tunnelOn: 1, pid: null });
  expect(() => db.run("INSERT INTO remotes (node, localPort, remotePort, addedAt) VALUES ('b', 5858, 5757, 1)")).toThrow(/UNIQUE/);
  expect(db.query("SELECT COUNT(*) AS n FROM nodes").get()).toEqual({ n: 1 });
  db.close();
  openNodesDb().close(); // reopening keeps the remotes rows (IF NOT EXISTS)
  const again = new Database(path);
  expect(again.query("SELECT COUNT(*) AS n FROM remotes").get()).toEqual({ n: 1 });
  again.close();
});

test("forwards table exists with its columns and reopening the db is idempotent", () => {
  openNodesDb().close();
  const db = openNodesDb();
  const cols = db.query<{ name: string }, []>("PRAGMA table_info(forwards)").all().map((c) => c.name);
  expect(cols).toEqual(["node", "localPort", "remoteHost", "remotePort", "label", "pid", "addedAt", "paused"]);
  db.run("INSERT INTO forwards (node, localPort, remotePort, addedAt) VALUES ('a', 8080, 80, 1)");
  expect(db.query<{ paused: number }, []>("SELECT paused FROM forwards").get()!.paused).toBe(0);
  expect(db.query<{ remoteHost: string }, []>("SELECT remoteHost FROM forwards").get()!.remoteHost).toBe("127.0.0.1");
  expect(() => db.run("INSERT INTO forwards (node, localPort, remotePort, addedAt) VALUES ('b', 8080, 81, 1)")).toThrow();
  db.close();
  const again = openNodesDb();
  expect(again.query("SELECT 1 FROM forwards WHERE localPort = 8080").get()).not.toBeNull();
  expect(again.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(NODES_SCHEMA_VERSION);
  again.close();
});

test("a v3 file without the thread columns and tables gains them, keeps its rows, and reopening is a no-op", () => {
  const path = join(nodesDir(), "nodes.db");
  openNodesDb().close();
  const raw = new Database(path);
  for (const t of ["threads", "replies", "inbound", "wakes"]) raw.run(`DROP TABLE ${t}`);
  raw.run("DROP INDEX inbox_node_thread");
  raw.run("ALTER TABLE outbox DROP COLUMN thread");
  raw.run("ALTER TABLE inbox DROP COLUMN thread");
  raw.run("ALTER TABLE nodes DROP COLUMN autoTurns");
  raw.run("ALTER TABLE nodes DROP COLUMN needsOwnerAt");
  raw.run("INSERT INTO nodes (name, alias, addedAt) VALUES ('a', 'a1', 1)");
  raw.close();
  const db = openNodesDb();
  const cols = (t: string) => db.query<{ name: string }, []>(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  expect(cols("outbox")).toContain("thread");
  expect(cols("inbox")).toContain("thread");
  expect(db.query("SELECT name, autoTurns, needsOwnerAt FROM nodes").all()).toEqual([{ name: "a", autoTurns: 0, needsOwnerAt: null }]);
  const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
  for (const t of ["threads", "replies", "inbound", "wakes"]) expect(tables).toContain(t);
  expect(db.query("SELECT 1 FROM sqlite_master WHERE name='inbox_node_thread'").get()).not.toBeNull();
  db.close();
  const again = openNodesDb();
  expect(again.query("SELECT COUNT(*) AS n FROM nodes").get()).toEqual({ n: 1 });
  again.close();
});
