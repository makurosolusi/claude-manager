import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addQuestion, openQuestions } from "../src/tasks/questions.store.ts";
import { openTasksDb, TASKS_SCHEMA_VERSION } from "../src/tasks/tasks.db.ts";

const dirs: string[] = [];
const dbPath = () => {
  const d = mkdtempSync(join(tmpdir(), "tasks-db-"));
  dirs.push(d);
  return join(d, "tasks", "tasks.db");
};
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const insertTask = (db: Database) =>
  db.query<{ id: number }, []>("INSERT INTO tasks (project, cwd, scope, title, status, source, created_at, updated_at) VALUES ('p','/p','p','t','todo','owner',1,1) RETURNING id").get()!.id;

describe("openTasksDb", () => {
  test("a fresh open creates every table at the current version; a reopen is idempotent", () => {
    const path = dbPath();
    const a = openTasksDb(path);
    insertTask(a);
    a.close();
    const b = openTasksDb(path);
    expect(b.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(TASKS_SCHEMA_VERSION);
    const tables = b.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'task%' ORDER BY name").all().map((r) => r.name);
    expect(tables).toEqual(["task_brain", "task_cursors", "task_docs", "task_history", "task_holds", "task_inbox", "task_links", "task_proofs", "task_reminded", "task_reopened", "task_runs","task_turns", "task_wishes", "tasks"]);
    expect(b.query("SELECT COUNT(*) AS n FROM tasks").get()).toEqual({ n: 1 });
    const runCols = b.query<{ name: string }, []>("PRAGMA table_info(task_runs)").all().map((c) => c.name);
    expect(runCols).toContain("evidence");
    expect(runCols).toContain("resumed_at");
    expect(runCols).toContain("ends");
    const taskCols = b.query<{ name: string }, []>("PRAGMA table_info(tasks)").all().map((c) => c.name);
    expect(taskCols).not.toContain("blocked_by");
    b.close();
  });

  test("the worker index is made on open without a version bump, once, and serves the shared-worker lookup", () => {
    const path = dbPath();
    const a = openTasksDb(path);
    // An existing database without the index (made by an older binary) gets it on the next open.
    a.run("DROP INDEX task_runs_agent");
    a.close();
    const indexes = (db: ReturnType<typeof openTasksDb>) => db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='task_runs'").all().map((r) => r.name);
    const b = openTasksDb(path);
    expect(indexes(b)).toContain("task_runs_agent");
    b.close();
    const c = openTasksDb(path);
    expect(c.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(2);
    expect(indexes(c).filter((n) => n === "task_runs_agent")).toHaveLength(1);
    const plan = c.query<{ detail: string }, []>("EXPLAIN QUERY PLAN SELECT agent_id FROM task_runs WHERE agent_id IN ('a','b') GROUP BY agent_id HAVING COUNT(DISTINCT task_id) > 1").all();
    expect(plan.map((p) => p.detail).join(" | ")).toContain("task_runs_agent");
    c.close();
  });

  test("an old db gains the kind/doc columns and the inbox and doc tables; opening again changes nothing", () => {
    const path = dbPath();
    const a = openTasksDb(path);
    const id = insertTask(a);
    // What a db from before the request/doc support looks like: no kind/doc columns, no inbox tables.
    a.run("DROP INDEX tasks_doc");
    a.run("ALTER TABLE tasks DROP COLUMN kind");
    a.run("ALTER TABLE tasks DROP COLUMN doc");
    a.run("DROP TABLE task_inbox");
    a.run("DROP TABLE task_docs");
    a.close();
    const schema = (db: Database) => db.query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE name IN ('tasks','task_inbox','task_docs','tasks_doc','task_inbox_open') ORDER BY name").all().map((r) => r.sql);
    const b = openTasksDb(path);
    expect(b.query<{ name: string }, []>("PRAGMA table_info(tasks)").all().map((c) => c.name)).toEqual(expect.arrayContaining(["kind", "doc"]));
    expect(b.query("SELECT kind, doc FROM tasks WHERE id = ?").get(id)).toEqual({ kind: null, doc: null });
    expect(b.query("SELECT COUNT(*) AS n FROM task_inbox").get()).toEqual({ n: 0 });
    expect(b.query("SELECT COUNT(*) AS n FROM task_docs").get()).toEqual({ n: 0 });
    const first = schema(b);
    expect(b.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(2);
    b.close();
    const c = openTasksDb(path);
    expect(schema(c)).toEqual(first);
    expect(c.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(2);
    c.close();
  });

  test("minutes an older binary wrote on an owner request from a helper's time limit are taken back; the manager's plan and a step keep theirs", () => {
    const path = dbPath();
    const a = openTasksDb(path);
    const row = (minutes: number, by: string[], parent: number | null = null) => {
      const id = insertTask(a);
      a.run("UPDATE tasks SET est_min = ?, parent_id = ? WHERE id = ?", [minutes, parent, id]);
      for (const b of by) a.run("INSERT INTO task_history (task_id, at, by, kind, field, new) VALUES (?, 1, ?, 'field', 'estMin', ?)", [id, b, String(minutes)]);
      return id;
    };
    const helper = row(20, ["manager:m1", "host"]);
    const plan = row(15, ["host", "manager:m1"]);
    const filed = row(40, []); // given when it was filed: no field row
    const step = row(25, ["host"], plan);
    a.close();
    const b = openTasksDb(path);
    expect([helper, plan, filed, step].map((id) => b.query<{ m: number | null }, [number]>("SELECT est_min AS m FROM tasks WHERE id = ?").get(id)!.m)).toEqual([null, 15, 40, 25]);
    b.close();
  });

  test("an old db gains the question and snooze tables with its data untouched, and an older binary still opens it", () => {
    const path = dbPath();
    const a = openTasksDb(path);
    const id = insertTask(a);
    a.run("INSERT INTO task_history (task_id, at, by, kind) VALUES (?, 1, 'host', 'created')", [id]);
    // What a db from before this support looks like.
    a.run("DROP TABLE IF EXISTS owner_questions");
    a.run("DROP TABLE IF EXISTS needs_snooze");
    const data = (db: Database) => ["tasks", "task_history"].map((t) => db.query(`SELECT * FROM ${t}`).all());
    const before = data(a);
    a.close();

    const b = openTasksDb(path);
    expect(data(b)).toEqual(before);
    const names = b.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE tbl_name IN ('owner_questions','needs_snooze') AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
    expect(names).toEqual(["needs_snooze", "owner_questions", ...["closed", "delivery", "open", "pictures", "task", "waiting"].map((i) => `owner_questions_${i}`)]);
    b.run("INSERT INTO owner_questions (manager_id, project, task_id, text, asked_at) VALUES ('m1','p',?,'Release now?',5)", [id]);
    expect(b.query("SELECT * FROM owner_questions").get()).toEqual({
      id: 1, manager_id: "m1", project: "p", task_id: id, text: "Release now?", recommend: null, options: "[]", source: "tool", asked_at: 5, passed: 0,
      state: "open", answer: null, by: null, closed_at: null, why: null, delivery_uuid: null, delivered_at: null, pictures: null, place: null,
    });
    expect(() => b.run("INSERT INTO owner_questions (manager_id, project, task_id, text, asked_at) VALUES ('m1','p',999,'x',5)")).toThrow(/FOREIGN KEY/);
    b.run("INSERT INTO needs_snooze (key, until, by) VALUES ('question:1', 9, 'owner:loopback')");
    // An older binary refuses only a higher user_version than its own, which is 2.
    expect(b.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(2);
    b.close();

    const c = openTasksDb(path); // a reopen keeps the rows
    expect(c.query("SELECT text FROM owner_questions").all()).toEqual([{ text: "Release now?" }]);
    expect(c.query("SELECT key, until FROM needs_snooze").all()).toEqual([{ key: "question:1", until: 9 }]);
    c.close();
  });

  test("questions stored before pictures gain the column and keep their rows", () => {
    const path = dbPath();
    const a = openTasksDb(path);
    a.run("DROP INDEX owner_questions_pictures");
    a.run("ALTER TABLE owner_questions DROP COLUMN pictures");
    a.run("INSERT INTO owner_questions (manager_id, project, text, asked_at) VALUES ('m1','p','Release now?',5)");
    a.close();
    const b = openTasksDb(path);
    expect(b.query("SELECT text, pictures FROM owner_questions").all()).toEqual([{ text: "Release now?", pictures: null }]);
    b.close();
  });

  test("questions stored before places read with none, a new one keeps its place, and an older binary still writes", () => {
    const path = dbPath();
    const a = openTasksDb(path);
    a.run("ALTER TABLE owner_questions DROP COLUMN place");
    const older = "INSERT INTO owner_questions (manager_id, project, task_id, text, recommend, options, pictures, source, asked_at) VALUES ('m1','p',NULL,?,NULL,'[]',NULL,'tool',5)";
    a.run(older, ["Release now?"]);
    a.close();
    const b = openTasksDb(path);
    expect(openQuestions(b, "m1").map((q) => [q.text, q.place])).toEqual([["Release now?", null]]);
    addQuestion(b, { managerId: "m1", project: "p", taskId: null, text: "Does it work?", recommend: null, options: [], place: "#/jobs/12", source: "tool", askedAt: 6 });
    b.run(older, ["And this?"]);
    b.close();
    const c = openTasksDb(path);
    expect(openQuestions(c, "m1").map((q) => [q.text, q.place])).toEqual([["Release now?", null], ["And this?", null], ["Does it work?", "#/jobs/12"]]);
    expect(c.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(2);
    c.close();
  });

  test("an old db gains task_links with its data untouched and stays openable by an older binary", () => {
    const path = dbPath();
    const a = openTasksDb(path);
    insertTask(a);
    a.run("DROP TABLE task_links");
    const before = a.query("SELECT * FROM tasks").all();
    a.close();
    const b = openTasksDb(path);
    expect(b.query("SELECT * FROM tasks").all()).toEqual(before);
    expect(b.query("SELECT COUNT(*) AS n FROM task_links").get()).toEqual({ n: 0 });
    // An older binary refuses only a higher user_version than its own, which is 2.
    expect(b.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(2);
    b.close();
  });

  test("an old db gains task_reopened and task_runs.resumed_at and ends and keeps its runs", () => {
    const path = dbPath();
    const a = openTasksDb(path);
    const id = insertTask(a);
    a.run("INSERT INTO task_runs (manager_id, run_key, task_id, role, wstatus, link, started_at) VALUES ('m1','r1',?,'coder','done','explicit',5)", [id]);
    a.run("DROP TABLE task_reopened");
    a.run("ALTER TABLE task_runs DROP COLUMN resumed_at");
    a.run("ALTER TABLE task_runs DROP COLUMN ends");
    const tasks = a.query("SELECT * FROM tasks").all();
    const runs = a.query<Record<string, unknown>, []>("SELECT * FROM task_runs").all();
    a.close();
    const b = openTasksDb(path);
    expect(b.query("SELECT * FROM tasks").all()).toEqual(tasks);
    expect(b.query("SELECT * FROM task_runs").all()).toEqual(runs.map((r) => ({ ...r, resumed_at: null, ends: null })));
    expect(b.query("SELECT COUNT(*) AS n FROM task_reopened").get()).toEqual({ n: 0 });
    expect(b.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(2);
    b.close();
  });

  const columns = (db: Database, table: string) => db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all().map((c) => c.name);

  test("a fresh db has the reminder, alias and wish tables and the inbox answer column", () => {
    const db = openTasksDb(dbPath());
    expect(columns(db, "drive_state")).toEqual(["manager_id", "day", "count", "no_progress", "sig", "next_at", "woke_at"]);
    expect(columns(db, "task_reminded")).toEqual(["task_id", "at"]);
    expect(columns(db, "project_keys")).toEqual(["alias", "key"]);
    expect(columns(db, "task_wishes")).toEqual(["task_id", "n", "text", "state", "note", "at", "by"]);
    expect(columns(db, "task_inbox")).toContain("answer");
    db.close();
  });

  test("an old db gains them with its task and inbox rows untouched, and a second open changes nothing", () => {
    const path = dbPath();
    const a = openTasksDb(path);
    const id = insertTask(a);
    a.run("INSERT INTO task_inbox (manager_id, project, cwd, channel, msg_uuid, text, at, task_id) VALUES ('m1','p','/p','web','u1','do it',5,?)", [id]);
    for (const t of ["drive_state", "task_reminded", "project_keys", "task_wishes"]) a.run(`DROP TABLE ${t}`);
    a.run("ALTER TABLE task_inbox DROP COLUMN answer");
    const tasks = a.query("SELECT * FROM tasks").all();
    const inbox = a.query<Record<string, unknown>, []>("SELECT * FROM task_inbox").all();
    a.close();
    const schema = (db: Database) => db.query("SELECT name, sql, rootpage FROM sqlite_master ORDER BY name").all();

    const b = openTasksDb(path);
    expect(b.query("SELECT * FROM tasks").all()).toEqual(tasks);
    expect(b.query("SELECT * FROM task_inbox").all()).toEqual(inbox.map((r) => ({ ...r, answer: null })));
    for (const t of ["drive_state", "task_reminded", "project_keys", "task_wishes"]) expect(b.query(`SELECT COUNT(*) AS n FROM ${t}`).get()).toEqual({ n: 0 });
    expect(b.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(2);
    const first = schema(b);
    b.close();

    const c = openTasksDb(path);
    expect(schema(c)).toEqual(first);
    expect(c.query("SELECT * FROM task_inbox").all()).toEqual(inbox.map((r) => ({ ...r, answer: null })));
    c.close();
  });

  test("a drive_state from before woke_at gets the column and keeps its rows", () => {
    const path = dbPath();
    const old = openTasksDb(path);
    old.run("INSERT INTO drive_state (manager_id, day, count, no_progress, sig, next_at) VALUES ('m1', '2026-12-18', 2, 1, 's', 9)");
    old.run("ALTER TABLE drive_state DROP COLUMN woke_at");
    old.close();
    openTasksDb(path).close();
    const db = openTasksDb(path);
    expect(db.query("SELECT * FROM drive_state").all()).toEqual([{ manager_id: "m1", day: "2026-12-18", count: 2, no_progress: 1, sig: "s", next_at: 9, woke_at: 0 }]);
    db.close();
  });

  test("a wish starts open, and its number is used once per task", () => {
    const db = openTasksDb(dbPath());
    const add = () => db.run("INSERT INTO task_wishes (task_id, n, text) VALUES (1, 1, 'dark mode')");
    add();
    expect(db.query("SELECT state FROM task_wishes").get()).toEqual({ state: "open" });
    expect(add).toThrow(/UNIQUE/);
    db.close();
  });

  test("refuses a schema newer than this binary's", () => {
    const path = dbPath();
    openTasksDb(path).close();
    const raw = new Database(path);
    raw.run(`PRAGMA user_version = ${TASKS_SCHEMA_VERSION + 1}`);
    raw.close();
    expect(() => openTasksDb(path)).toThrow(/newer than this claude-manager/);
  });

  test("the directory is 0700 and the files 0600", () => {
    const path = dbPath();
    const db = openTasksDb(path);
    insertTask(db);
    expect(statSync(join(path, "..")).mode & 0o777).toBe(0o700);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(`${path}-wal`).mode & 0o777).toBe(0o600);
    db.close();
  });

  test("a tasks.db without task_runs.aside gets the column, its runs not aside", () => {
    const path = dbPath();
    const old = openTasksDb(path);
    const id = insertTask(old);
    old.run("INSERT INTO task_runs (manager_id, run_key, task_id, role, wstatus, link, started_at) VALUES ('m', 'r1', ?, 'coder', 'running', 'auto', 1)", [id]);
    old.run("ALTER TABLE task_runs DROP COLUMN aside");
    old.close();
    openTasksDb(path).close();
    const db = openTasksDb(path);
    expect(db.query("SELECT run_key, aside FROM task_runs").all()).toEqual([{ run_key: "r1", aside: 0 }]);
    db.close();
  });

  test("history is append-only and foreign keys are enforced", () => {
    const db = openTasksDb(dbPath());
    const id = insertTask(db);
    db.run("INSERT INTO task_history (task_id, at, by, kind) VALUES (?, 1, 'host', 'created')", [id]);
    expect(() => db.run("UPDATE task_history SET by = 'x'")).toThrow(/append-only/);
    expect(() => db.run("DELETE FROM task_history")).toThrow(/append-only/);
    expect(() => db.run("INSERT INTO task_history (task_id, at, by, kind) VALUES (999, 1, 'host', 'created')")).toThrow(/FOREIGN KEY/);
    db.close();
  });
});
