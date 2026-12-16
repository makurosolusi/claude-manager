import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.ts";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const V2 = `CREATE TABLE feedback (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, cm_version TEXT NOT NULL, os TEXT NOT NULL, device TEXT NOT NULL, fingerprint TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'new', note TEXT, count INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, client_id TEXT);
  CREATE TABLE occurrence (id INTEGER PRIMARY KEY AUTOINCREMENT, feedback_id INTEGER NOT NULL REFERENCES feedback(id) ON DELETE CASCADE, body TEXT NOT NULL, cm_version TEXT NOT NULL, os TEXT NOT NULL, device TEXT NOT NULL, created_at INTEGER NOT NULL, client_id TEXT);
  INSERT INTO feedback (kind,title,body,cm_version,os,device,fingerprint,status,created_at,updated_at) VALUES
   ('bug','a','b','1','x','phone','fp-aaaaaaaa','new',1,1),
   ('bug','b','b','1','x','phone','fp-bbbbbbbb','accepted',2,5),
   ('bug','c','b','1','x','laptop','fp-cccccccc','duplicate',3,3),
   ('bug','d','b','1','x','laptop','fp-dddddddd','rejected',4,4),
   ('bug','e','b','1','x','laptop','fp-eeeeeeee','done',5,5);`;
const DEVICE = "CREATE TABLE device (name TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL); INSERT INTO device VALUES ('old','h',1);";

function legacy(version: 2 | 3) {
  const dir = mkdtempSync(join(tmpdir(), "fb-mig4-"));
  dirs.push(dir);
  const raw = new Database(join(dir, "feedback.db"));
  raw.exec(V2 + (version === 3 ? DEVICE : ""));
  raw.exec(`PRAGMA user_version = ${version}`);
  raw.close();
  return dir;
}

const rows = (db: Database) => db.query("SELECT id, status, machine, labels, claimed_by, project FROM feedback ORDER BY id").all();
const version = (db: Database) => (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;

describe("migration to v4", () => {
  for (const v of [2, 3] as const) {
    test(`from v${v}: keeps every row, maps old statuses, and a second open changes nothing`, () => {
      const dir = legacy(v);
      const db = openDb(dir);
      expect(version(db)).toBe(6);
      const first = rows(db);
      expect(first).toEqual([
        { id: 1, status: "new", machine: "phone", labels: "[]", claimed_by: null, project: "" },
        { id: 2, status: "claimed", machine: "phone", labels: "[]", claimed_by: "owner", project: "" },
        { id: 3, status: "done", machine: "laptop", labels: '["duplicate"]', claimed_by: null, project: "" },
        { id: 4, status: "done", machine: "laptop", labels: '["rejected"]', claimed_by: null, project: "" },
        { id: 5, status: "done", machine: "laptop", labels: "[]", claimed_by: null, project: "" },
      ]);
      expect(db.query("SELECT name FROM device").all()).toEqual(v === 3 ? [{ name: "old" }] : []);
      db.close();
      const again = openDb(dir);
      expect(version(again)).toBe(6);
      expect(rows(again)).toEqual(first);
      again.close();
    });
  }

  test("re-running the v4 step on a half-migrated database adds only what is missing", () => {
    const dir = legacy(3);
    openDb(dir).close();
    const raw = new Database(join(dir, "feedback.db"));
    raw.run("PRAGMA user_version = 3");
    raw.close();
    const db = openDb(dir);
    expect(version(db)).toBe(6);
    expect(rows(db)).toHaveLength(5);
    db.close();
  });

  test("a fresh database has the new tables", () => {
    const dir = mkdtempSync(join(tmpdir(), "fb-mig4-"));
    dirs.push(dir);
    const db = openDb(dir);
    const names = (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
    for (const t of ["reader_token", "project_owner", "comment", "block", "meta", "device"]) expect(names).toContain(t);
    db.close();
  });
});
