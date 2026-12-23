import { beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { startNeeds } from "../src/needs/needs.host.ts";
import { addQuestion, answerQuestion, reopenAnsweredBy, reopenQuestion } from "../src/tasks/questions.store.ts";
import { startTasks } from "../src/tasks/tasks.host.ts";
import { getTask, updateFields, upsertTask } from "../src/tasks/tasks.store.ts";
import type { TaskStatus } from "../src/tasks/tasks.types.ts";
import type { TasksVerbs } from "../src/tasks/tasks.verbs.types.ts";
import { fakeReg } from "./tasks.fixture.ts";
import { useTempHome } from "./test.home.ts";

// A task parked on him leaves "Needs you" as soon as he acts on it, and his Undo brings it back (QC 27, T-1053).

const home = useTempHome();
const BY = "owner:loopback";
let clock = 1000;
let r: ReturnType<typeof rig>;
beforeEach(() => { clock = 1000; r = rig(); });

function rig() {
  const reg = fakeReg([{ id: "m1", cwd: "/p", projectKey: "p", brainKey: "p", transcriptPath: null }]);
  const told: string[][] = [];
  const t = startTasks({ reg, log: () => undefined, budgetPaused: () => false, dbPath: join(home.home, "tasks.db"), now: () => clock, everyMs: 3_600_000, onChanged: (ids) => void told.push(ids) });
  t.dispose();
  const db = t.db!;
  const needs = startNeeds({ db, managers: () => [{ id: "m1" }], approvals: () => [], state: () => ({ state: "idle", reason: "ready", since: null, workers: 0, asks: 0 }), finish: t.finish, emit: () => undefined, log: () => undefined, now: () => clock, later: () => undefined });
  const call = <V extends keyof TasksVerbs>(v: V, a: TasksVerbs[V]["args"]) => (t.handlers[v] as (x: unknown, c: unknown) => TasksVerbs[V]["result"])(a, {});
  return {
    db, reg, told,
    parked: (status: TaskStatus = "review") => upsertTask(db, { project: "p", cwd: "/p", managerId: "m1", title: "New colours", source: "owner", kind: "request", status, assigneeName: "owner" }, "host", clock).task.id,
    /** One act of his, a second after the last. */
    move: (id: number, from: TaskStatus, status: TaskStatus) => { clock += 1000; return call("tasks.status", { id, from, status, by: BY }); },
    comment: (id: number, text = "make it darker") => { clock += 1000; return call("tasks.comment", { id, text, by: BY }); },
    ask: (taskId: number) => addQuestion(db, { managerId: "m1", project: "p", taskId, text: "Which blue?", recommend: null, options: [], source: "tool", askedAt: clock }).id,
    view: needs.view,
    waits: async () => (await needs.view()).items.map((i) => i.key),
  };
}

describe("a task that waits on him", () => {
  test("Send back: off the list and its number at once, the page is told, no turn starts, and Undo brings it back", async () => {
    const id = r.parked();
    expect((await r.view()).items).toEqual([expect.objectContaining({ key: `task:${id}`, review: true, detail: "Finished, waits for your check." })]);
    r.move(id, "review", "in_progress");
    r.comment(id);
    expect(await r.waits()).toEqual([]);
    expect(r.told.at(-1)).toEqual(["m1"]);
    expect(r.reg.sent).toEqual([]);
    r.move(id, "in_progress", "review");
    expect(await r.waits()).toEqual([`task:${id}`]);
    r.move(id, "review", "in_progress"); // sent back again after the Undo
    expect(await r.waits()).toEqual([]);
  });
  test("Accept: gone, and Undo brings it back", async () => {
    const id = r.parked();
    r.move(id, "review", "done");
    expect(await r.waits()).toEqual([]);
    r.move(id, "done", "review");
    expect(await r.waits()).toEqual([`task:${id}`]);
  });
  test("moved by himself to any open column, or commented on: it is the team's", async () => {
    for (const [from, to] of [["in_progress", "blocked"], ["todo", "in_progress"], ["in_progress", "review"]] as const) {
      const id = r.parked(from);
      r.move(id, from, to);
      expect(await r.waits()).toEqual([]);
    }
    const id = r.parked("in_progress");
    r.comment(id);
    expect(await r.waits()).toEqual([]);
    expect(r.reg.sent).toEqual([]);
  });
  test("an open question on the same task stays, whatever he does to the task", async () => {
    const id = r.parked();
    const q = r.ask(id);
    r.move(id, "review", "in_progress");
    r.comment(id);
    expect(await r.waits()).toEqual([`question:${q}`]);
  });
  test("answered: a later change of the task does not ask him again; the manager can park it on him anew", async () => {
    const id = r.parked("in_progress");
    const q = r.ask(id);
    answerQuestion(r.db, q, "navy", BY, (clock += 1000));
    updateFields(r.db, id, { priority: 0 }, BY, (clock += 1000));
    expect(await r.waits()).toEqual([]);
    updateFields(r.db, id, { assigneeName: "owner" }, "manager:m1", (clock += 1000));
    expect(await r.waits()).toEqual([`task:${id}`]);
  });
  test("with two questions, the first answer leaves the task on him; taking an answer back parks it again", async () => {
    const id = r.parked("in_progress");
    const [a, b] = [r.ask(id), r.ask(id)];
    answerQuestion(r.db, a, "navy", BY, (clock += 1000));
    expect(getTask(r.db, id)!.assigneeName).toBe("owner");
    answerQuestion(r.db, b, "yes", BY, (clock += 1000), "u1");
    expect(getTask(r.db, id)!.assigneeName).toBeNull();
    reopenAnsweredBy(r.db, "m1", "u1", (clock += 1000));
    expect(getTask(r.db, id)!.assigneeName).toBe("owner");
    answerQuestion(r.db, b, "yes", BY, (clock += 1000));
    reopenQuestion(r.db, b, (clock += 1000));
    expect(getTask(r.db, id)!.assigneeName).toBe("owner");
  });
  test("an Undo of a move he did not make parks nothing on him: somebody has it since, or the manager moved it", async () => {
    const id = r.parked();
    r.move(id, "review", "in_progress");
    updateFields(r.db, id, { assigneeName: "cody" }, "manager:m1", (clock += 1000));
    r.move(id, "in_progress", "review");
    expect(getTask(r.db, id)!.assigneeName).toBe("cody");
  });
});
