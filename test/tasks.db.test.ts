import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
    expect(tables).toEqual(["task_brain", "task_cursors", "task_history", "task_runs", "tasks"]);
    expect(b.query("SELECT COUNT(*) AS n FROM tasks").get()).toEqual({ n: 1 });
    const runCols = b.query<{ name: string }, []>("PRAGMA table_info(task_runs)").all().map((c) => c.name);
    expect(runCols).toContain("evidence");
    const taskCols = b.query<{ name: string }, []>("PRAGMA table_info(tasks)").all().map((c) => c.name);
    expect(taskCols).not.toContain("blocked_by");
    b.close();
  });

  test("v3: the worker index exists after open, survives a reopen and serves the shared-worker lookup", () => {
    const path = dbPath();
    const a = openTasksDb(path);
    // An existing v2 database (before the index) upgrades on the next open.
    a.run("DROP INDEX task_runs_agent");
    a.run("PRAGMA user_version = 2");
    a.close();
    const indexes = (db: ReturnType<typeof openTasksDb>) => db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='task_runs'").all().map((r) => r.name);
    const b = openTasksDb(path);
    expect(indexes(b)).toContain("task_runs_agent");
    b.close();
    const c = openTasksDb(path);
    expect(c.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(3);
    expect(indexes(c).filter((n) => n === "task_runs_agent")).toHaveLength(1);
    const plan = c.query<{ detail: string }, []>("EXPLAIN QUERY PLAN SELECT agent_id FROM task_runs WHERE agent_id IN ('a','b') GROUP BY agent_id HAVING COUNT(DISTINCT task_id) > 1").all();
    expect(plan.map((p) => p.detail).join(" | ")).toContain("task_runs_agent");
    c.close();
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
