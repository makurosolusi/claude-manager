import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startTasks } from "../src/tasks/tasks.host.ts";
import { taskAnalytics } from "../src/tasks/tasks.analytics.ts";
import { ownerHandlers } from "../src/tasks/tasks.owner.ts";
import { getTask, listHistory, movedTimes, type NewTask, upsertTask } from "../src/tasks/tasks.store.ts";
import { BOUNCE_WHY } from "../src/tasks/tasks.types.ts";
import type { TasksVerbs } from "../src/tasks/tasks.verbs.types.ts";
import { fakeReg } from "./tasks.fixture.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function setup(now: () => number = () => 1000, managers: Parameters<typeof fakeReg>[0] = []) {
  const d = mkdtempSync(join(tmpdir(), "tasks-owner-"));
  dirs.push(d);
  const reg = fakeReg(managers);
  const t = startTasks({ reg, log: () => undefined, budgetPaused: () => false, dbPath: join(d, "tasks.db"), now, everyMs: 3_600_000 });
  t.dispose();
  const call = <V extends keyof TasksVerbs>(v: V, a: TasksVerbs[V]["args"]) => (t.handlers[v] as (x: unknown, c: unknown) => TasksVerbs[V]["result"])(a, {});
  return { db: t.db!, call, reg };
}
const by = "owner:loopback";

const M1 = "11111111-aaaa-4000-8000-000000000001"; // test-only
const M2 = "22222222-aaaa-4000-8000-000000000002"; // test-only
const mgr = (id: string, key: string) => ({ id, cwd: "/tmp/proj", projectKey: key, brainKey: key, transcriptPath: null });

/** A backlog task of /tmp/proj without a manager; M1 works in its project and M2 in another one. */
function assignable() {
  const s = setup(() => 1000, [mgr(M1, "-tmp-proj"), mgr(M2, "-tmp-other")]);
  const { task } = s.call("tasks.create", { cwd: "/tmp/proj", title: "Fix invoice total", by });
  s.call("tasks.status", { id: task.id, status: "backlog", from: "todo", by });
  const give = (managerId: string | null, from: string | null, back?: "backlog") => s.call("tasks.assign", { id: task.id, managerId, from, by, back });
  const stored = () => s.call("tasks.get", { id: task.id }).task;
  return { ...s, id: task.id, give, stored };
}

test("giving a backlog task moves it to todo, writes history and wakes the manager once", () => {
  const { db, reg, id, give } = assignable();
  expect(give(M1, null)).toMatchObject({ task: { managerId: M1, status: "todo" }, was: { status: "backlog" } });
  expect(reg.sent).toEqual([{ id: M1, text: expect.stringContaining("Fix invoice total") }]);
  expect(reg.notes).toEqual([]);
  expect(listHistory(db, id).items.find((h) => h.field === "managerId")).toMatchObject({ old: null, new: M1, by });
});

test("a card made in a folder spelled another way lands in the project the folder has", () => {
  const { db, call } = setup();
  db.run("INSERT INTO project_keys (alias, key) VALUES ('-tmp-Proj', '-tmp-proj')");
  expect(call("tasks.create", { cwd: "/tmp/Proj", title: "Merged before", by }).task).toMatchObject({ project: "-tmp-proj", scope: "-tmp-proj", cwd: "/tmp/Proj" });
  const h = ownerHandlers({ db, host: fakeReg([]), log: () => undefined, now: () => 1000, budgetPaused: () => false, same: (a, b) => a.toLowerCase() === b.toLowerCase() });
  expect(h["tasks.create"]({ cwd: "/tmp/PROJ", title: "Not merged yet", by }).task.project).toBe("-tmp-proj");
});

test("a second first give is a 409 and wakes nobody; the same manager is told again and the status stays", () => {
  const { reg, call, id, give } = assignable();
  give(M1, null);
  expect(() => give(M1, null)).toThrow("given to someone else meanwhile");
  expect(reg.sent).toHaveLength(1);
  call("tasks.status", { id, status: "in_progress", from: "todo", by });
  const again = give(M1, M1);
  expect(again.task).toMatchObject({ status: "in_progress", managerId: M1 });
  expect(again.was).toBeUndefined();
  expect(reg.sent).toHaveLength(2);
});

test("an unknown manager, another project's manager and a closed task are refused and change nothing", () => {
  const { reg, call, id, give, stored } = assignable();
  expect(() => give("33333333-aaaa-4000-8000-000000000003", null)).toThrow("no manager");
  expect(() => give(M2, null)).toThrow("another project");
  expect(stored()).toMatchObject({ managerId: null, status: "backlog" });
  call("tasks.status", { id, status: "cancelled", from: "backlog", by });
  expect(() => give(M1, null)).toThrow("is closed");
  expect(reg.sent).toEqual([]);
});

test("Undo takes the manager off and puts the task back in backlog, with a note and no wake", () => {
  const { reg, give } = assignable();
  const { was } = give(M1, null);
  expect(give(null, M1, was!.status).task).toMatchObject({ managerId: null, status: "backlog" });
  expect(reg.sent).toHaveLength(1);
  expect(reg.notes).toEqual([{ id: M1, text: expect.stringContaining("back from you") }]);
});

test("taking back without `back` keeps the status; Undo after the work started is a 409", () => {
  const { reg, call, id, give, stored } = assignable();
  give(M1, null);
  expect(give(null, M1).task).toMatchObject({ managerId: null, status: "todo" });
  expect(reg.sent).toHaveLength(1);
  give(M1, null);
  call("tasks.status", { id, status: "in_progress", from: "todo", by });
  expect(() => give(null, M1, "backlog")).toThrow("cannot go back to backlog");
  expect(stored()).toMatchObject({ managerId: M1, status: "in_progress" });
});

test("moving a task to another manager tells the old one without a wake and wakes the new one; a gone one is skipped", () => {
  const { reg, give } = assignable();
  const M3 = "44444444-aaaa-4000-8000-000000000004"; // test-only
  reg.managers.push(mgr(M3, "-tmp-proj"));
  give(M1, null);
  give(M3, M1);
  expect(reg.notes).toEqual([{ id: M1, text: expect.stringContaining("back from you") }]);
  expect(reg.sent.map((s) => s.id)).toEqual([M1, M3]);
  reg.managers = reg.managers.filter((m) => m.id !== M3);
  give(M1, M3);
  expect(reg.notes).toHaveLength(1);
  expect(reg.sent.map((s) => s.id)).toEqual([M1, M3, M1]);
});

test("only an owner actor may assign", () => {
  const { call, id } = assignable();
  expect(() => call("tasks.assign", { id, managerId: M1, from: null, by: "manager:11111111" })).toThrow("by must be");
});

test("Undo of his own last move brings back the reason and the time it had been there; an ordinary move does not", () => {
  const clock = { now: 1000 };
  const { db, call } = setup(() => clock.now);
  const { task } = call("tasks.create", { cwd: "/tmp/proj", title: "Ship it", by });
  const move = (status: "todo" | "blocked", from: "todo" | "blocked", undo?: true, who = by) => call("tasks.status", { id: task.id, status, from, by: who, undo }).task;
  const movedAt = () => movedTimes(db, [task.id]).get(task.id);
  clock.now = 2000;
  move("blocked", "todo");
  db.run("UPDATE tasks SET why = 'needs the key' WHERE id = ?", [task.id]);

  clock.now = 5000;
  expect(move("todo", "blocked").why).toBeNull();
  expect(movedAt()).toBe(5000);
  clock.now = 6000;
  expect(move("blocked", "todo", true)).toMatchObject({ status: "blocked", why: "needs the key" });
  expect(movedAt()).toBe(2000);
  expect(listHistory(db, task.id).items.filter((h) => h.kind === "status")).toHaveLength(3); // both moves stay

  clock.now = 7000;
  move("todo", "blocked");
  expect(move("blocked", "todo").why).toBeNull(); // dragged back, no Undo button
  expect(movedAt()).toBe(7000);
  clock.now = 8000;
  move("todo", "blocked");
  expect(move("blocked", "todo", true, "owner:phone").why).toBeNull(); // somebody else's move is not taken back
  expect(movedAt()).toBe(8000);
});

test("the owner sending a review back records a bounce that analytics count as sent back", () => {
  const { db, call } = setup();
  const { task } = call("tasks.create", { cwd: "/tmp/proj", title: "Review the auth PR", by });
  call("tasks.status", { id: task.id, status: "review", from: "todo", by });
  call("tasks.status", { id: task.id, status: "in_progress", from: "review", by });
  const rows = listHistory(db, task.id).items.filter((h) => h.kind === "status");
  expect(rows.map((h) => [h.old, h.new, h.why])).toEqual([["review", "in_progress", BOUNCE_WHY], ["todo", "review", null]]);
  expect(taskAnalytics(db, 0, 2000).tasks.find((r) => r.id === task.id)!.bounces).toBe(1);
});

test("his Done on the last step closes the request and its open plan, and his Undo opens all three again", () => {
  const { db, call } = setup();
  const add = (o: Pick<NewTask, "title" | "status"> & Partial<NewTask>) => upsertTask(db, { project: "-tmp-proj", cwd: "/tmp/proj", source: "manager", ...o }, "host", 500).task.id;
  const request = add({ title: "New checkout", source: "owner", kind: "request", status: "review" });
  const step = add({ title: "Paste the key", status: "blocked", parentId: request, assigneeName: "owner", why: "needs a key" });
  const plan = add({ title: "Checkout plan", status: "todo", parentId: request, kind: "plan" });
  const statuses = () => [request, step, plan].map((id) => getTask(db, id)!.status);
  call("tasks.status", { id: step, status: "done", from: "blocked", by });
  expect(statuses()).toEqual(["done", "done", "done"]);
  call("tasks.status", { id: step, status: "blocked", from: "done", by, undo: true });
  expect(statuses()).toEqual(["review", "blocked", "todo"]);
});

test("accepting a review or any other owner move is not a bounce", () => {
  const { db, call } = setup();
  const { task } = call("tasks.create", { cwd: "/tmp/proj", title: "Ship it", by });
  call("tasks.status", { id: task.id, status: "in_progress", from: "todo", by });
  call("tasks.status", { id: task.id, status: "review", from: "in_progress", by });
  call("tasks.status", { id: task.id, status: "done", from: "review", by });
  expect(listHistory(db, task.id).items.filter((h) => h.why === BOUNCE_WHY)).toEqual([]);
});
