import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startTasks } from "../src/tasks/tasks.host.ts";
import { taskAnalytics } from "../src/tasks/tasks.analytics.ts";
import { listHistory, movedTimes } from "../src/tasks/tasks.store.ts";
import { BOUNCE_WHY } from "../src/tasks/tasks.types.ts";
import type { TasksVerbs } from "../src/tasks/tasks.verbs.types.ts";
import { fakeReg } from "./tasks.fixture.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function setup(now: () => number = () => 1000) {
  const d = mkdtempSync(join(tmpdir(), "tasks-owner-"));
  dirs.push(d);
  const t = startTasks({ reg: fakeReg([]), log: () => undefined, budgetPaused: () => false, dbPath: join(d, "tasks.db"), now, everyMs: 3_600_000 });
  t.dispose();
  const call = <V extends keyof TasksVerbs>(v: V, a: TasksVerbs[V]["args"]) => (t.handlers[v] as (x: unknown, c: unknown) => TasksVerbs[V]["result"])(a, {});
  return { db: t.db!, call };
}
const by = "owner:loopback";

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

test("accepting a review or any other owner move is not a bounce", () => {
  const { db, call } = setup();
  const { task } = call("tasks.create", { cwd: "/tmp/proj", title: "Ship it", by });
  call("tasks.status", { id: task.id, status: "in_progress", from: "todo", by });
  call("tasks.status", { id: task.id, status: "review", from: "in_progress", by });
  call("tasks.status", { id: task.id, status: "done", from: "review", by });
  expect(listHistory(db, task.id).items.filter((h) => h.why === BOUNCE_WHY)).toEqual([]);
});
