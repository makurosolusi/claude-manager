import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addQuestion } from "../src/tasks/questions.store.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { applyStep, getTask, upsertTask, type NewTask } from "../src/tasks/tasks.store.ts";
import { sweepSteps } from "../src/tasks/tasks.sweep.steps.ts";
import type { TaskStatus } from "../src/tasks/tasks.types.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function setup() {
  const d = mkdtempSync(join(tmpdir(), "tasks-sweep-steps-"));
  dirs.push(d);
  const db = openTasksDb(join(d, "tasks.db"));
  const add = (status: TaskStatus, parentId: number | null = null, o: Partial<NewTask> = {}) =>
    upsertTask(db, { project: "p", cwd: "/p", title: status, source: "manager", status, parentId, ...o }, "host", 1).task.id;
  /** A parent closed by a status row alone, the way it was before steps closed with it. */
  const closed = (id: number, result = "finished") => {
    db.run("UPDATE tasks SET status = 'done', result = ? WHERE id = ?", [result, id]);
    db.run("INSERT INTO task_history (task_id, at, by, kind, field, old, new) VALUES (?, 2, 'host', 'status', 'status', 'review', 'done')", [id]);
  };
  const statuses = (...ids: number[]) => ids.map((id) => getTask(db, id)!.status);
  return { db, add, closed, statuses };
}

describe("sweepSteps", () => {
  test("closes review steps and documents at any depth, leaves other steps, runs once, and the parent's Undo opens them", () => {
    const s = setup();
    const parent = s.add("review");
    const review = s.add("review", parent);
    const below = s.add("review", review);
    const todo = s.add("todo", parent);
    const doc = s.add("todo", parent, { kind: "plan" });
    s.closed(parent);
    expect(sweepSteps(s.db, 10).sort((a, b) => a - b)).toEqual([review, below, doc]);
    expect(s.statuses(review, below, todo, doc)).toEqual(["done", "done", "todo", "done"]);
    const written = () => s.db.query("SELECT total_changes() AS n").get();
    const before = written();
    expect(sweepSteps(s.db, 11)).toEqual([]);
    expect(written()).toEqual(before);
    applyStep(s.db, getTask(s.db, parent)!, { status: "review", why: null, undo: true, history: [{ kind: "status", field: "status", old: "done", new: "review" }] }, "owner:loopback", 12);
    expect(s.statuses(parent, review, below, todo, doc)).toEqual(["review", "review", "review", "todo", "todo"]);
  });

  test("leaves the steps of a merged parent, and of one that never moved", () => {
    const s = setup();
    const merged = s.add("review");
    const under = s.add("review", merged);
    s.closed(merged, "merged");
    const born = s.add("done");
    const lone = s.add("review", born);
    expect(sweepSteps(s.db, 10)).toEqual([]);
    expect(s.statuses(under, lone)).toEqual(["review", "review"]);
  });

  test.each(["done", "cancelled"] as const)("under a %s parent only review steps and documents close; what nobody finished or decided stays", (to) => {
    const s = setup();
    const parent = s.add("review");
    const review = s.add("review", parent);
    const doc = s.add("todo", parent, { kind: "plan" });
    const parked = s.add("blocked", parent, { assigneeName: "owner" });
    const asked = s.add("review", parent);
    addQuestion(s.db, { managerId: "m1", project: "p", taskId: asked, text: "Which one?", recommend: null, options: [], source: "tool", askedAt: 1 });
    const open = [s.add("todo", parent), s.add("in_progress", parent), s.add("blocked", parent)];
    s.closed(parent);
    s.db.run("UPDATE tasks SET status = ? WHERE id = ?", [to, parent]);
    expect(sweepSteps(s.db, 10)).toEqual([review, doc]);
    expect(s.statuses(review, doc, parked, asked, ...open)).toEqual([to, to, "blocked", "review", "todo", "in_progress", "blocked"]);
  });
});
