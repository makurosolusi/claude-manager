import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { step } from "../src/tasks/tasks.machine.ts";
import {
  addHistory, applyStep, endRun, findByExt, getTask, listHistory, listTasks, MOVED_SQL, movedTimes, openRuns, refreshRun, runsOf, updateFields, upsertRun,
  upsertTask, type NewTask,
} from "../src/tasks/tasks.store.ts";

const dirs: string[] = [];
const fresh = () => {
  const d = mkdtempSync(join(tmpdir(), "tasks-store-"));
  dirs.push(d);
  return openTasksDb(join(d, "tasks.db"));
};
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const base = (o: Partial<NewTask> = {}): NewTask => ({ project: "p", cwd: "/p", title: "task", source: "owner", ...o });

describe("upsertTask", () => {
  test("inserts with a created history row; the same (source, scope, extId) returns the existing row", () => {
    const db = fresh();
    const a = upsertTask(db, base({ source: "manager", scope: "m1:0", extId: "1", title: "first" }), "manager:m1", 10);
    expect(a.created).toBe(true);
    expect(a.task).toMatchObject({ id: 1, status: "todo", priority: 2, unverified: false, title: "first", createdAt: 10 });
    const b = upsertTask(db, base({ source: "manager", scope: "m1:0", extId: "1", title: "again" }), "manager:m1", 20);
    expect(b).toMatchObject({ created: false, task: { id: 1, title: "first" } });
    expect(upsertTask(db, base({ source: "manager", scope: "m1:1", extId: "1" }), "host", 30).created).toBe(true);
    expect(listHistory(db, 1).items.map((h) => [h.kind, h.new, h.by])).toEqual([["created", "todo", "manager:m1"]]);
    expect(findByExt(db, "manager", "m1:1", "1")!.id).toBe(2);
    expect(upsertTask(db, base({ status: "in_progress" }), "host", 40).task.startedAt).toBe(40);
  });
});

describe("listTasks step counts", () => {
  test("documents and notes under a task are not its steps", () => {
    const db = fresh();
    const { task } = upsertTask(db, base(), "host", 1);
    const under = (o: Partial<NewTask>) => upsertTask(db, base({ parentId: task.id, ...o }), "host", 1);
    under({ status: "done" });
    under({});
    under({ kind: "plan", status: "done" });
    under({ kind: "research" });
    under({ source: "brain", status: "done" });
    expect(listTasks(db, {}).items.find((t) => t.id === task.id)).toMatchObject({ subtasks: 2, subtasksDone: 1 });
  });
});

describe("movedTimes", () => {
  test("reads the history of the asked tasks only, never every task's by kind", () => {
    const plan = fresh().query<{ detail: string }, [string]>(`EXPLAIN QUERY PLAN ${MOVED_SQL}`).all("[1]").map((r) => r.detail);
    const history = plan.filter((l) => /\btask_history\b/.test(l));
    expect(history.length).toBeGreaterThan(0);
    expect(history.filter((l) => !l.includes("task_history_task (task_id=?)"))).toEqual([]);
    expect(plan.filter((l) => l.includes("kind=?"))).toEqual([]);
  });

  test("no ids, no times", () => {
    const db = fresh();
    upsertTask(db, base(), "host", 1);
    expect(movedTimes(db, [])).toEqual(new Map());
  });

  test("thinking again is a move, an ordinary field change is not", () => {
    const db = fresh();
    const { task } = upsertTask(db, base(), "host", 1);
    addHistory(db, task.id, { kind: "field", field: "title", old: "task", new: "renamed" }, "owner:x", 2);
    expect(movedTimes(db, [task.id])).toEqual(new Map());
    addHistory(db, task.id, { kind: "field", field: "rethink", new: "not a loop" }, "manager:test", 3);
    expect(movedTimes(db, [task.id])).toEqual(new Map([[task.id, 3]]));
  });
});

describe("updateFields", () => {
  test("writes history only for values that change", () => {
    const db = fresh();
    const { task } = upsertTask(db, base(), "host", 1);
    expect(updateFields(db, task.id, { title: "task", priority: 2 }, "owner:x", 2)).toBe(0);
    expect(updateFields(db, task.id, { title: "renamed", priority: 0, assigneeName: "ana" }, "owner:x", 3)).toBe(3);
    expect(getTask(db, task.id)).toMatchObject({ title: "renamed", priority: 0, assigneeName: "ana", updatedAt: 3 });
    const fields = listHistory(db, task.id).items.filter((h) => h.kind === "field").map((h) => [h.field, h.old, h.new]);
    expect(fields.sort()).toEqual([["assigneeName", null, "ana"], ["priority", "2", "0"], ["title", "task", "renamed"]]);
    expect(updateFields(db, 999, { title: "x" }, "host", 4)).toBe(0);
  });
});

describe("applyStep", () => {
  test("is a compare-and-set: a stale task snapshot changes nothing", () => {
    const db = fresh();
    const { task } = upsertTask(db, base(), "host", 1);
    const s = step(task, { kind: "launch", runKey: "k1", role: "coder" }, { runs: [] })!;
    expect(applyStep(db, task, s, "host", 5)).toBe(true);
    expect(getTask(db, task.id)).toMatchObject({ status: "in_progress", startedAt: 5 });
    expect(applyStep(db, task, s, "host", 6)).toBe(false);
    expect(listHistory(db, task.id).items.filter((h) => h.kind === "status")).toHaveLength(1);
  });

  test("done sets done_at and leaving done clears it", () => {
    const db = fresh();
    const { task } = upsertTask(db, base(), "host", 1);
    expect(applyStep(db, task, step(task, { kind: "completed" }, { runs: [] })!, "manager:m", 7)).toBe(true);
    const done = getTask(db, task.id)!;
    expect(done).toMatchObject({ status: "done", doneAt: 7 });
    applyStep(db, done, step(done, { kind: "mirror", status: "todo" }, { runs: [] })!, "manager:m", 8);
    expect(getTask(db, task.id)).toMatchObject({ status: "todo", doneAt: null });
  });
});

describe("listTasks", () => {
  const seed = () => {
    const db = fresh();
    for (let i = 1; i <= 7; i++) upsertTask(db, base({ title: `job ${i}`, project: i % 2 ? "a" : "b", managerId: i <= 3 ? "m1" : "m2", status: i === 7 ? "done" : "todo", assigneeRole: i === 2 ? "coder" : null }), "host", 100 + Math.floor(i / 2));
    return db;
  };

  test("keyset pages stay stable when newer tasks arrive between pages", () => {
    const db = seed();
    const p1 = listTasks(db, { limit: 3 });
    expect(p1.items.map((t) => t.id)).toEqual([7, 6, 5]);
    expect(p1.next).toBe("102:5");
    upsertTask(db, base({ title: "new" }), "host", 999);
    const p2 = listTasks(db, { limit: 3, cursor: p1.next! });
    expect(p2.items.map((t) => t.id)).toEqual([4, 3, 2]);
    const p3 = listTasks(db, { limit: 3, cursor: p2.next! });
    expect(p3.items.map((t) => t.id)).toEqual([1]);
    expect(p3.next).toBeNull();
    expect(() => listTasks(db, { cursor: "junk" })).toThrow(/bad cursor/);
  });

  test("filters by project, manager, agent, status and title; counts ignore the status filter", () => {
    const db = seed();
    expect(listTasks(db, { project: "a" }).items.map((t) => t.id)).toEqual([7, 5, 3, 1]);
    expect(listTasks(db, { managerId: "m1", project: "b" }).items.map((t) => t.id)).toEqual([2]);
    expect(listTasks(db, { agent: "coder" }).items.map((t) => t.id)).toEqual([2]);
    expect(listTasks(db, { q: "job 4" }).items.map((t) => t.id)).toEqual([4]);
    expect(listTasks(db, { q: "%" }).items).toEqual([]);
    const page = listTasks(db, { project: "a", status: ["done"] });
    expect(page.items.map((t) => t.id)).toEqual([7]);
    expect(page.counts).toMatchObject({ todo: 3, done: 1, review: 0 });
  });

  test("aggregates runs, tokens and subtasks per row", () => {
    const db = seed();
    upsertTask(db, base({ parentId: 1, title: "child" }), "host", 50);
    const run = { managerId: "m1", taskId: 1, agentId: "a", name: "w", role: "coder", model: "opus", wstatus: "running", link: "auto" as const, rid: null, startedAt: 1 };
    upsertRun(db, { ...run, runKey: "k1" });
    upsertRun(db, { ...run, runKey: "k2" });
    endRun(db, "m1", "k1", { outcome: "verified", endedAt: 2, tokens: 100 });
    endRun(db, "m1", "k2", { outcome: "failed", endedAt: 3, tokens: 50 });
    expect(listTasks(db, { q: "job 1" }).items[0]).toMatchObject({ id: 1, runs: 2, tokens: 150, subtasks: 1, agentIds: ["a", "a"] });
    expect(listTasks(db, { q: "job 3" }).items[0]).toMatchObject({ runs: 0, tokens: null, subtasks: 0, agentIds: [] });
    // Worker "a" also runs task 3: its cost cannot be split, so neither task carries its agent ids (the API then shows no $).
    upsertRun(db, { ...run, taskId: 3, runKey: "k3" });
    upsertRun(db, { ...run, taskId: 4, agentId: "solo", runKey: "k4" });
    expect(listTasks(db, { q: "job 1" }).items[0]!.agentIds).toEqual([]);
    expect(listTasks(db, { q: "job 3" }).items[0]!.agentIds).toEqual([]);
    expect(listTasks(db, { q: "job 4" }).items[0]!.agentIds).toEqual(["solo"]);
  });
});

describe("listTasks docs filter", () => {
  test("only keeps research and plan documents, hide drops them (kind-less tasks stay), and counts follow", () => {
    const db = fresh();
    upsertTask(db, base({ title: "work" }), "host", 1);
    upsertTask(db, base({ title: "req", kind: "request" }), "host", 2);
    upsertTask(db, base({ title: "res", kind: "research", doc: "docs/research/a.md" }), "host", 3);
    upsertTask(db, base({ title: "plan", kind: "plan", doc: "docs/plans/b.md" }), "host", 4);
    const titles = (docs?: "only" | "hide") => listTasks(db, { docs }).items.map((t) => t.title).sort();
    expect(titles()).toEqual(["plan", "req", "res", "work"]);
    expect(titles("only")).toEqual(["plan", "res"]);
    expect(titles("hide")).toEqual(["req", "work"]);
    expect(listTasks(db, { docs: "only" }).counts.todo + listTasks(db, { docs: "only" }).counts.backlog).toBe(2);
  });
});

describe("listTasks lastRun", () => {
  test("carries the newest run by start time, null without runs, and the subquery uses index task_runs_task", () => {
    const db = fresh();
    upsertTask(db, base({ title: "a" }), "host", 1);
    upsertTask(db, base({ title: "b" }), "host", 2);
    const run = { managerId: "m1", taskId: 1, agentId: "a", name: "w1", role: "coder", model: "opus", wstatus: "running", link: "auto" as const, rid: null };
    upsertRun(db, { ...run, runKey: "k1", startedAt: 10 });
    upsertRun(db, { ...run, runKey: "k2", name: "w2", role: "tester", model: null, startedAt: 20 });
    endRun(db, "m1", "k1", { outcome: "failed", endedAt: 15, tokens: 1 });
    const byId = new Map(listTasks(db, {}).items.map((t) => [t.id, t]));
    expect(byId.get(1)!.lastRun).toEqual({ name: "w2", role: "tester", model: null, wstatus: "running", startedAt: 20, endedAt: null, outcome: null });
    expect(byId.get(2)!.lastRun).toBeNull();
    endRun(db, "m1", "k2", { outcome: "verified", endedAt: 30, tokens: 1 });
    expect(listTasks(db, { q: "a" }).items[0]!.lastRun).toMatchObject({ name: "w2", endedAt: 30, outcome: "verified" });
    const plan = db.query("EXPLAIN QUERY PLAN SELECT name FROM task_runs WHERE task_id = 1 ORDER BY started_at DESC, run_key DESC LIMIT 1").all().map((r: any) => r.detail).join(" ");
    expect(plan).toContain("task_runs_task");
  });
});

describe("runs and history", () => {
  test("a resumed run reopens; an ended run's evidence stays frozen", () => {
    const db = fresh();
    const { task } = upsertTask(db, base(), "host", 1);
    const run = { managerId: "m1", runKey: "k", taskId: task.id, agentId: "a", name: null, role: "coder", model: null, wstatus: "running", link: "explicit" as const, rid: "r-aaaaaaaa", startedAt: 1 };
    upsertRun(db, run);
    const ev = { label: "ok", status: "DONE" as const, need: "none" as const, commits: ["abc"], files: ["a.ts"] };
    refreshRun(db, "m1", "k", "completed", ev);
    expect(endRun(db, "m1", "k", { outcome: "verified", endedAt: 5, tokens: 9 })).toBe(true);
    expect(endRun(db, "m1", "k", { outcome: "failed", endedAt: 6, tokens: 9 })).toBe(false);
    refreshRun(db, "m1", "k", "completed", { ...ev, label: "changed" });
    expect(runsOf(db, task.id)[0]).toMatchObject({ outcome: "verified", commits: ["abc"], evidence: { label: "ok" } });
    expect(openRuns(db, "m1")).toEqual([]);
    upsertRun(db, { ...run, wstatus: "running" });
    expect(openRuns(db, "m1")).toHaveLength(1);
  });

  test("every end of a run is kept, also the one of a row from before the list", () => {
    const db = fresh();
    const { task } = upsertTask(db, base(), "host", 1);
    const run = { managerId: "m1", runKey: "k", taskId: task.id, agentId: "a", name: null, role: "coder", model: null, wstatus: "running", link: "explicit" as const, rid: "r-aaaaaaaa", startedAt: 1 };
    const ends = () => db.query<{ ends: string | null }, []>("SELECT ends FROM task_runs").get()!.ends;
    const end = (endedAt: number) => endRun(db, "m1", "k", { outcome: "verified", endedAt, tokens: 1 });
    upsertRun(db, run);
    upsertRun(db, run);
    expect(ends()).toBeNull();
    expect(end(5)).toBe(true);
    expect(end(6)).toBe(false);
    expect(ends()).toBe("[5]");
    upsertRun(db, run);
    end(9);
    expect(ends()).toBe("[5,9]");
    db.run("UPDATE task_runs SET ends = NULL"); // as an older version left it
    upsertRun(db, run);
    expect(ends()).toBe("[9]");
    end(12);
    expect(ends()).toBe("[9,12]");
  });

  test("history pages newest first", () => {
    const db = fresh();
    const { task } = upsertTask(db, base(), "host", 1);
    for (let i = 0; i < 4; i++) addHistory(db, task.id, { kind: "comment", new: `c${i}` }, "owner:x", 2 + i);
    const p1 = listHistory(db, task.id, undefined, 2);
    expect(p1.items.map((h) => h.new)).toEqual(["c3", "c2"]);
    const p2 = listHistory(db, task.id, p1.next!, 2);
    expect(p2.items.map((h) => h.new)).toEqual(["c1", "c0"]);
    expect(listHistory(db, task.id, p2.next!, 2)).toMatchObject({ items: [{ kind: "created" }], next: null });
  });
});
