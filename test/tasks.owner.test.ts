import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startTasks } from "../src/tasks/tasks.host.ts";
import { taskAnalytics } from "../src/tasks/tasks.analytics.ts";
import { listHistory } from "../src/tasks/tasks.store.ts";
import { BOUNCE_WHY } from "../src/tasks/tasks.types.ts";
import type { TasksVerbs } from "../src/tasks/tasks.verbs.types.ts";
import { fakeReg } from "./tasks.fixture.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function setup() {
  const d = mkdtempSync(join(tmpdir(), "tasks-owner-"));
  dirs.push(d);
  const t = startTasks({ reg: fakeReg([]), log: () => undefined, budgetPaused: () => false, dbPath: join(d, "tasks.db"), now: () => 1000, everyMs: 3_600_000 });
  t.dispose();
  const call = <V extends keyof TasksVerbs>(v: V, a: TasksVerbs[V]["args"]) => (t.handlers[v] as (x: unknown, c: unknown) => TasksVerbs[V]["result"])(a, {});
  return { db: t.db!, call };
}
const by = "owner:loopback";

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
