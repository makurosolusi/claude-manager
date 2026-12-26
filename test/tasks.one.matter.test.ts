import { beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { startNeeds } from "../src/needs/needs.host.ts";
import type { FinishAsk } from "../src/tasks/tasks.finish.ts";
import { startTasks } from "../src/tasks/tasks.host.ts";
import { getTask, listHistory, movedTimes, upsertTask, type NewTask } from "../src/tasks/tasks.store.ts";
import { fire, type SyncCtx } from "../src/tasks/tasks.sync.ts";
import type { TaskStatus } from "../src/tasks/tasks.types.ts";
import type { TasksVerbs } from "../src/tasks/tasks.verbs.types.ts";
import type { NeedsVerbs } from "../src/needs/needs.types.ts";
import { fakeReg } from "./tasks.fixture.ts";
import { useTempHome } from "./test.home.ts";

// A request and its steps that wait on him are one matter: they close together, by whatever path, and one Undo brings them back (T-1824).

const home = useTempHome();
const BY = "owner:loopback";
let clock = 1000;
let r: ReturnType<typeof rig>;
beforeEach(() => { clock = 1000; r = rig(); });

function rig() {
  const reg = fakeReg([{ id: "m1", cwd: "/p", projectKey: "p", brainKey: "p", transcriptPath: null }]);
  const t = startTasks({ reg, log: () => undefined, budgetPaused: () => false, dbPath: join(home.home, "tasks.db"), now: () => clock, everyMs: 3_600_000, onChanged: () => undefined });
  t.dispose();
  const db = t.db!;
  const asks: FinishAsk[] = [];
  const needs = startNeeds({ db, managers: () => [{ id: "m1" }], approvals: () => [], state: () => ({ state: "idle", reason: "ready", since: null, workers: 0, asks: 0 }), finish: { asks: () => ({ items: asks, complete: true }), closed: () => [] }, emit: () => undefined, log: () => undefined, now: () => clock, later: () => undefined });
  const add = (o: Partial<NewTask>) => upsertTask(db, { project: "p", cwd: "/p", managerId: "m1", title: "a step", source: "manager", ...o }, "host", clock).task.id;
  const request = add({ title: "New colours", source: "owner", kind: "request", status: "review" });
  const run = (verb: string, a: unknown): unknown => { clock += 1000; return (t.handlers as Record<string, (x: unknown, c: unknown) => unknown>)[verb]!(a, {}); };
  return {
    db, reg, add, asks, needs, request,
    /** Parked on him in the request, as `status`. */
    parked: (status: TaskStatus = "blocked", o: Partial<NewTask> = {}) => add({ parentId: request, status, why: "try it on your phone", assigneeName: "owner", ...o }),
    status: (id: number, from: TaskStatus, to: TaskStatus, undo?: true) => run("tasks.status", { id, from, status: to, by: BY, ...(undo ? { undo } : {}) }),
    decide: (a: Omit<TasksVerbs["tasks.decide"]["args"], "id" | "by">) => run("tasks.decide", { id: request, by: BY, ...a }),
    finish: (a: Omit<NeedsVerbs["tasks.finish"]["args"], "by">, by: string) => run("tasks.finish", { ...a, by }) as { batch: string },
    close: (ids: number[], as: "done" | "cancelled" = "done") => run("tasks.close", { managerId: "m1", ids, as, reason: "merged", evidence: "abc1234", result: "The new colours are live" }),
    of: (id: number) => { const x = getTask(db, id)!; return [x.status, x.why, x.assigneeName]; },
    waits: async () => (await needs.view()).items.map((i) => i.key),
  };
}

/** The request closed: what waited on him went with it, a step of the team did not. `undo` brings back exactly that. */
async function closesWithIt(close: () => unknown, as: TaskStatus, undo?: () => unknown): Promise<void> {
  const step = r.parked("blocked");
  const deep = r.parked("todo", { parentId: step });
  const team = r.add({ parentId: r.request, status: "in_progress" });
  const earlier = r.parked("done");
  const old = r.of(earlier);
  await close();
  expect(r.of(r.request)[0]).toBe(as);
  expect(r.of(step)).toEqual([as, null, "owner"]);
  expect(r.of(deep)[0]).toBe(as);
  expect(r.of(team)[0]).toBe("in_progress");
  expect(await r.waits()).toEqual([]);
  const row = listHistory(r.db, r.request).items.find((h) => h.kind === "status")!;
  expect(listHistory(r.db, step).items[0]).toMatchObject({ kind: "status", old: "blocked", new: as, by: row.by, ref: expect.stringContaining(`with:${row.id}:`) });
  if (!undo) return;
  await undo();
  expect(r.of(r.request)[0]).toBe("review");
  expect(r.of(step)).toEqual(["blocked", "try it on your phone", "owner"]);
  expect(r.of(deep)).toEqual(["todo", "try it on your phone", "owner"]);
  expect(r.of(earlier)).toEqual(old);
  expect(movedTimes(r.db, [step]).has(step)).toBe(false); // closed and undone: it is as old as it was
}

describe("a request that closes takes along what waited on him for it", () => {
  test("his Accept, and Undo", () => closesWithIt(() => r.decide({ act: "accept", from: "review" }), "done", () => r.decide({ act: "undo", from: "done" })));
  test("his Drop, and Undo", () => closesWithIt(() => r.decide({ act: "drop", from: "review" }), "cancelled", () => r.decide({ act: "undo", from: "cancelled" })));
  test("his move on the board, and Undo", () => closesWithIt(() => r.status(r.request, "review", "done"), "done", () => r.status(r.request, "done", "review", true)));
  for (const [where, by] of [["Close on the page", BY], ["Telegram", "telegram:1"]] as const) {
    test(`${where}, and Undo`, () => {
      let batch = "";
      return closesWithIt(() => { batch = r.finish({ ids: [r.request] }, by).batch; }, "done", () => r.finish({ batch, undo: true }, by));
    });
  }
  test("the manager's tasks_close; his Undo on the board brings it back", () => closesWithIt(() => r.close([r.request]), "done", () => r.status(r.request, "done", "review", true)));
  test("the automatic close", () => {
    const s: SyncCtx = { db: r.db, host: r.reg, git: {} as SyncCtx["git"], log: () => undefined, now: () => clock, record: () => null, brainDone: () => undefined, since: 0, reviewChecked: new Map() };
    return closesWithIt(async () => expect(await fire(s, r.request, { kind: "completed" }, "host")).toBe(true), "done");
  });

  test("tasks_close with the request and its step, in either order, is no conflict", () => {
    for (const flip of [false, true]) {
      r.db.run("UPDATE tasks SET status = 'review' WHERE id = ?", [r.request]);
      const ids = [r.request, r.parked("review")];
      r.close(flip ? ids.reverse() : ids);
      expect(ids.map((id) => r.of(id)[0])).toEqual(["done", "done"]);
    }
  });
  test("Not right yet later is no undo: the step stays closed", () => {
    const step = r.parked();
    r.decide({ act: "accept", from: "review" });
    r.decide({ act: "reopen", from: "done", why: "too dark" });
    expect(r.of(r.request)[0]).toBe("todo");
    expect(r.of(step)[0]).toBe("done");
  });
  test("a step that moved again after the close is left alone by the Undo", () => {
    const step = r.parked();
    r.decide({ act: "accept", from: "review" });
    r.status(step, "done", "in_progress");
    r.decide({ act: "undo", from: "done" });
    expect(r.of(step)[0]).toBe("in_progress");
  });
  test("a closing step that is no request takes nothing along", () => {
    const step = r.add({ parentId: r.request, status: "review" });
    const below = r.parked("todo", { parentId: step });
    r.status(step, "review", "done");
    expect(r.of(below)[0]).toBe("todo");
  });
});

describe("his done on a step that waited on him", () => {
  test("accepts the request in review too; one Undo takes both back, and the manager hears of both", () => {
    const step = r.parked();
    r.status(step, "blocked", "done");
    expect(r.of(r.request)[0]).toBe("done");
    expect(r.reg.notes.map((n) => n.text)).toEqual([expect.stringContaining(`T-${step} "a step" from blocked to done`), expect.stringContaining(`T-${r.request} "New colours" from review to done`)]);
    r.status(step, "done", "blocked", true);
    expect(r.reg.notes).toHaveLength(4);
    expect(r.of(r.request)[0]).toBe("review");
    expect(r.of(step)).toEqual(["blocked", "try it on your phone", "owner"]);
    expect(movedTimes(r.db, [r.request]).has(r.request)).toBe(false);
  });
  test("not with another step open, not when the request is still worked on, not for a step of the team", () => {
    const [one, two] = [r.parked(), r.parked()];
    r.status(one, "blocked", "done");
    expect(r.of(r.request)[0]).toBe("review");
    r.db.run("UPDATE tasks SET status = 'in_progress' WHERE id = ?", [r.request]);
    r.status(two, "blocked", "done");
    expect(r.of(r.request)[0]).toBe("in_progress");
    r.db.run("UPDATE tasks SET status = 'review' WHERE id = ?", [r.request]);
    const team = r.add({ parentId: r.request, status: "review" });
    r.status(team, "review", "done");
    expect(r.of(r.request)[0]).toBe("review");
  });
});

describe("Needs you lists one matter once", () => {
  test("the step stands for its request, parked or finished; a dismissed step does not", async () => {
    const step = r.parked();
    r.db.run("UPDATE tasks SET assignee_name = 'owner' WHERE id = ?", [r.request]);
    r.asks.push({ id: r.request, key: `finished:${r.request}:1`, managerId: "m1", project: "p", title: "New colours", moved: 1, why: "unverified" });
    expect(await r.waits()).toEqual([`task:${step}`]);
    await r.needs.handlers["needs.snooze"]!({ keys: [`task:${step}`], until: "dismiss", by: BY }, {} as never);
    expect((await r.waits()).toSorted()).toEqual([`finished:${r.request}:1`, `task:${r.request}`]);
  });
  test("a step left over from a closed request is gone, with its status as it was", async () => {
    const step = r.parked();
    r.db.run("UPDATE tasks SET status = 'done' WHERE id = ?", [r.request]); // closed before this rule
    expect(await r.waits()).toEqual([]);
    expect(r.of(step)[0]).toBe("blocked");
  });
});
