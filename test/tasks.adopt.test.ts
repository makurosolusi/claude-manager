import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adoptWork, type AdoptChat } from "../src/tasks/tasks.adopt.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { moveOpenWork } from "../src/tasks/tasks.handover.ts";
import { type NewTask, upsertTask } from "../src/tasks/tasks.store.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const [A, B] = ["-tmp-a", "-tmp-b"];
const chat = (id: string, o: Partial<AdoptChat> = {}): AdoptChat => ({ id, cwd: "/tmp/a", projectKey: A, mode: "chat", pinned: false, createdAt: "2026-12-01T00:00:00.000Z", ...o });

function setup() {
  const d = mkdtempSync(join(tmpdir(), "tasks-adopt-"));
  dirs.push(d);
  const db = openTasksDb(join(d, "tasks.db"));
  const task = (project: string, managerId: string | null, o: Partial<NewTask> = {}) => upsertTask(db, { project, cwd: "/tmp/a", title: "x", source: "manager", managerId, ...o }, "host", 100).task.id;
  const ask = (project: string, managerId: string, state = "open", delivered: number | null = null) =>
    void db.run("INSERT INTO owner_questions (manager_id, project, text, asked_at, state, delivered_at) VALUES (?,?,'which?',1,?,?)", [managerId, project, state, delivered]);
  const message = (project: string, managerId: string, state = "open") =>
    void db.run("INSERT INTO task_inbox (manager_id, project, cwd, channel, msg_uuid, text, at, state) VALUES (?,?,'/tmp/a','dashboard',?,'hi',1,?)", [managerId, project, crypto.randomUUID(), state]);
  const owners = (table: string) => db.query<{ m: string | null }, []>(`SELECT manager_id AS m FROM ${table} ORDER BY id`).all().map((r) => r.m);
  const changes = () => db.query<{ n: number }, []>("SELECT total_changes() AS n").get()!.n;
  return { db, task, ask, message, owners, changes };
}

test("open work of a gone chat goes to the pinned chat, once; finished work, work without a chat and times stay", () => {
  const s = setup();
  s.task(A, "gone");
  s.task(A, "gone", { status: "done" });
  s.task(A, null);
  s.task(A, "new");
  s.ask(A, "gone");
  s.ask(A, "gone", "answered");
  s.ask(A, "gone", "answered", 5);
  s.message(A, "gone");
  s.message(A, "gone", "filed");
  const managers = [chat("new", { createdAt: "2026-12-20T00:00:00.000Z" }), chat("pin", { pinned: true })];
  expect(adoptWork(s.db, managers)).toEqual({ moved: 4, noChat: 0 });
  expect(s.owners("tasks")).toEqual(["pin", "gone", null, "new"]);
  expect(s.owners("owner_questions")).toEqual(["pin", "pin", "gone"]);
  expect(s.owners("task_inbox")).toEqual(["pin", "gone"]);
  expect(s.db.query("SELECT DISTINCT updated_at AS at FROM tasks").all()).toEqual([{ at: 100 }]);
  expect(s.db.query("SELECT COUNT(*) AS n FROM task_history WHERE kind <> 'created'").get()).toEqual({ n: 0 });
  const was = s.changes();
  expect(adoptWork(s.db, managers)).toEqual({ moved: 0, noChat: 0 });
  expect(s.changes()).toBe(was);
});

test("no pinned chat: the newest ordinary one", () => {
  const s = setup();
  s.task(A, "gone");
  adoptWork(s.db, [chat("old"), chat("new", { createdAt: "2026-12-20T00:00:00.000Z" }), chat("job", { createdAt: "2026-12-25T00:00:00.000Z", unattended: true })]);
  expect(s.owners("tasks")).toEqual(["new"]);
});

test("only job runs, Central, a terminal, another project or nothing: the work stays and is counted", () => {
  for (const managers of [[chat("j", { unattended: true, pinned: true }), chat("c", { central: true, pinned: true }), chat("t", { mode: "terminal" }), chat("b", { projectKey: B })], []]) {
    const s = setup();
    s.task(A, "gone");
    s.message(A, "gone");
    const was = s.changes();
    expect(adoptWork(s.db, managers)).toEqual({ moved: 0, noChat: 2 });
    expect(s.owners("tasks")).toEqual(["gone"]);
    expect(s.changes()).toBe(was);
  }
});

test("a gone chat with work in two projects: each part goes to the chat of its project, a merged key too", () => {
  const s = setup();
  s.task(A, "gone");
  s.task(B, "gone");
  s.db.run("INSERT INTO project_keys (alias, key) VALUES ('-tmp-B', ?)", [B]);
  expect(adoptWork(s.db, [chat("a"), chat("b", { projectKey: "-tmp-B" })])).toEqual({ moved: 2, noChat: 0 });
  expect(s.owners("tasks")).toEqual(["a", "b"]);
});

test("chats removed one after another: the work follows to each next one, waits while there is none, and goes to a new chat", () => {
  const s = setup();
  const [a, b, c] = [chat("a", { pinned: true }), chat("b"), chat("c", { createdAt: "2026-11-01T00:00:00.000Z" })];
  s.task(A, "a");
  s.ask(A, "a");
  s.message(A, "a");
  const holders = () => [...s.owners("tasks"), ...s.owners("owner_questions"), ...s.owners("task_inbox")];
  expect(adoptWork(s.db, [a, b, c])).toEqual({ moved: 0, noChat: 0 });
  for (const [left, heir] of [[[b, c], "b"], [[c], "c"]] as const) {
    expect(adoptWork(s.db, left)).toEqual({ moved: 3, noChat: 0 });
    expect(holders()).toEqual([heir, heir, heir]);
  }
  for (let i = 0; i < 2; i++) expect(adoptWork(s.db, [])).toEqual({ moved: 0, noChat: 3 });
  expect(holders()).toEqual(["c", "c", "c"]);
  expect(adoptWork(s.db, [chat("d")])).toEqual({ moved: 3, noChat: 0 });
  expect(holders()).toEqual(["d", "d", "d"]);
});

test("moveOpenWork without a project takes all of the chat's open work, with one only that part", () => {
  const s = setup();
  s.task(A, "one");
  s.task(B, "one");
  s.message(B, "one");
  expect(moveOpenWork(s.db, "one", "two", A)).toBe(1);
  expect(s.owners("tasks")).toEqual(["two", "one"]);
  expect(moveOpenWork(s.db, "one", "two")).toBe(2);
  expect([...s.owners("tasks"), ...s.owners("task_inbox")]).toEqual(["two", "two", "two"]);
});

test("2,000 open rows of a living chat: fast and no write", () => {
  const s = setup();
  s.db.transaction(() => { for (let i = 0; i < 2000; i++) s.task(A, "a", { title: `t${i}` }); })();
  const was = s.changes();
  const t0 = performance.now();
  expect(adoptWork(s.db, [chat("a")])).toEqual({ moved: 0, noChat: 0 });
  const ms = performance.now() - t0;
  console.log(`idle adoption over 2,000 rows: ${ms.toFixed(2)} ms`);
  expect(ms).toBeLessThan(100);
  expect(s.changes()).toBe(was);
});
