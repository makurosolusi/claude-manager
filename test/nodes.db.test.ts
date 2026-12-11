import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { nodesDir, openNodesDb } from "../src/nodes/nodes.db.ts";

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
  for (const t of ["outbox", "followers", "meta", "nodes", "inbox", "sends"]) expect(tables).toContain(t);
  expect(db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE name='inbox_node_acked'").get()).not.toBeNull();
  expect(db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(1);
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
  raw.run("PRAGMA user_version = 2");
  raw.close();
  expect(() => openNodesDb()).toThrow(CliError);
});
