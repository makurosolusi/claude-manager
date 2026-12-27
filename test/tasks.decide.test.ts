import type { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { requestDetail, requestsPage } from "../src/board/requests.host.ts";
import { CliError, REASON_STATUS } from "../src/cli.error.ts";
import { drivableTasks } from "../src/host/drive.wake.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { makeTasksModule } from "../src/server/tasks.api.ts";
import { decisions, holdOf } from "../src/tasks/tasks.decide.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { startFinish } from "../src/tasks/tasks.finish.ts";
import { requestTools } from "../src/tasks/tasks.mcp.ts";
import { getTask, updateFields, upsertTask } from "../src/tasks/tasks.store.ts";
import { syncRemoved, type SyncCtx, type TasksHost } from "../src/tasks/tasks.sync.ts";
import type { TaskStatus } from "../src/tasks/tasks.types.ts";
import type { TasksVerbs } from "../src/tasks/tasks.verbs.types.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const MID = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
const P = "-p";
const DAY = 86_400_000;
const T0 = Date.parse("2026-12-20T12:00:00Z"); // test-only
const OWNER = "owner:loopback";
const MGR = `manager:${MID}`;
let n = 0;

function setup(o: { paused?: boolean } = {}) {
  const path = join(home.app, `decide${n++}`, "tasks.db");
  let db: Database = openTasksDb(path);
  const clock = { now: T0 };
  const sent: string[] = [];
  const notes: string[] = [];
  const host = {
    list: () => [{ id: MID, cwd: "/p", projectKey: P, status: "waiting" } as ManagerRecord],
    send: async (_id: string, text: string) => void sent.push(text),
    workerControl: () => ({ note: async (text: string) => void notes.push(text) }),
    workNow: () => ({ working: false, last: "", shells: [] }),
  } as unknown as TasksHost;
  const open = () => decisions({ db, host, log: () => {}, now: () => clock.now, budgetPaused: () => o.paused ?? false });
  let api = open();
  const add = (title: string, status: TaskStatus = "todo", parentId: number | null = null) => {
    const t = upsertTask(db, { project: P, cwd: "/p", managerId: MID, scope: P, title, body: "", source: "owner", status, parentId }, OWNER, clock.now).task;
    db.run("UPDATE tasks SET kind = 'request' WHERE id = ? AND parent_id IS NULL", [t.id]);
    return t.id;
  };
  const decide = (id: number, act: TasksVerbs["tasks.decide"]["args"]["act"], extra: Partial<TasksVerbs["tasks.decide"]["args"]> = {}) =>
    api.decide({ id, act, from: getTask(db, id)!.status, by: OWNER, ...extra });
  const restart = () => {
    db.close();
    db = openTasksDb(path);
    api = open();
  };
  const row = (id: number) => requestsPage(db, () => null, { project: P, tz: "UTC" }, clock.now).days.flatMap((d) => d.rows).find((r) => r.id === id)!;
  return { get db() { return db; }, get api() { return api; }, clock, sent, notes, host, add, decide, restart, row };
}

const fails = (fn: () => unknown, status: 400 | 404 | 409, text: RegExp) => {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(CliError);
    expect(REASON_STATUS[(err as CliError).reason]).toBe(status);
    expect((err as CliError).message).toMatch(text);
    return;
  }
  throw new Error("expected a refusal");
};

describe("tasks.decide", () => {
  test("a put-off request comes back once at its date, also after a restart, and wakes the manager", () => {
    const s = setup();
    const id = s.add("put me off", "in_progress");
    expect(s.decide(id, "later", { until: T0 + DAY, why: "after the release" }).task.status).toBe("backlog");
    expect(s.row(id)).toMatchObject({ state: "later", decision: { act: "later", by: "owner", until: T0 + DAY, why: "after the release" } });
    expect(s.sent).toHaveLength(0);
    s.clock.now = T0 + DAY - 1;
    s.api.returnDue();
    expect(getTask(s.db, id)!.status).toBe("backlog");
    s.clock.now = T0 + 3 * DAY; // the host was down at the date
    s.restart();
    s.api.returnDue();
    s.api.returnDue();
    expect(getTask(s.db, id)!.status).toBe("todo");
    expect(s.sent).toHaveLength(1);
    expect(requestDetail(s.db, () => null, id, s.clock.now).decisions!.map((d) => [d.act, d.by])).toEqual([["later", "owner"], ["continue", "host"]]);
  });

  test("removing its chat leaves a put-off request held, and it still comes back at its date", async () => {
    const s = setup();
    const id = s.add("chat goes away", "in_progress");
    const busy = s.add("still being worked on", "in_progress");
    const run = (key: string, task: number) =>
      s.db.run("INSERT INTO task_runs (manager_id, run_key, task_id, role, wstatus, link, started_at) VALUES (?, ?, ?, 'coder', 'running', 'explicit', 1)", [MID, key, task]);
    run("r1", id);
    run("r2", busy);
    s.decide(id, "later", { until: T0 + DAY });
    s.host.list = () => [];
    await syncRemoved({ db: s.db, now: () => s.clock.now, log: () => {} } as unknown as SyncCtx, new Set());
    expect([getTask(s.db, id)!.status, getTask(s.db, busy)!.status]).toEqual(["backlog", "blocked"]);
    expect(s.row(id).state).toBe("later");
    s.clock.now = T0 + DAY;
    s.api.returnDue();
    expect(getTask(s.db, id)!.status).toBe("todo");
    expect(s.sent).toHaveLength(0);
  });

  test("with the budget paused the return is a note, not a wake", () => {
    const s = setup({ paused: true });
    const id = s.add("paused budget");
    s.decide(id, "later", { until: T0 + DAY });
    s.clock.now = T0 + DAY;
    const before = s.notes.length;
    s.api.returnDue();
    expect(s.sent).toHaveLength(0);
    expect(s.notes).toHaveLength(before + 1);
  });

  test("continue wakes, the other decisions are notes, and drop stops nothing", () => {
    const s = setup();
    const id = s.add("stop me", "in_progress");
    s.db.run("INSERT INTO task_runs (manager_id, run_key, task_id, role, wstatus, link, started_at) VALUES (?, 'r1', ?, 'coder', 'running', 'explicit', 1)", [MID, id]);
    expect(s.decide(id, "drop")).toMatchObject({ finishing: 1, task: { status: "cancelled" } });
    expect(s.notes[0]).toContain("nothing was stopped");
    expect(s.sent).toHaveLength(0);
    expect(s.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM task_runs WHERE ended_at IS NULL").get()!.n).toBe(1);
    expect(s.decide(id, "continue").task.status).toBe("todo");
    expect(s.sent).toHaveLength(1);
  });

  test("undo restores status and hold; a second undo, or one after a move, is 409", () => {
    const s = setup();
    const id = s.add("undo me", "review");
    s.decide(id, "keep", { why: "no hurry" });
    s.decide(id, "continue");
    expect(s.decide(id, "undo")).toMatchObject({ decision: null, task: { status: "backlog" } });
    expect(s.row(id)).toMatchObject({ state: "kept", decision: { act: "keep", why: "no hurry" } });
    fails(() => s.decide(id, "undo"), 409, /nothing to undo/);
    s.decide(id, "drop");
    updateFields(s.db, id, { priority: 1 }, OWNER, T0);
    s.db.run("UPDATE tasks SET status = 'todo' WHERE id = ?", [id]);
    fails(() => s.decide(id, "undo"), 409, /moved since/);
  });

  test("undo of Continue gives the request its age back", () => {
    const s = setup();
    const id = s.add("stuck one", "blocked");
    s.db.run("UPDATE tasks SET why = 'needs the key' WHERE id = ?", [id]);
    const before = s.row(id).movedAt;
    s.clock.now = T0 + DAY;
    s.decide(id, "continue");
    expect(s.row(id).movedAt).toBe(T0 + DAY);
    s.clock.now = T0 + 2 * DAY;
    s.decide(id, "undo");
    expect(getTask(s.db, id)).toMatchObject({ status: "blocked", why: "needs the key" });
    expect(s.row(id).movedAt).toBe(before!);
  });

  test("a stale from changes nothing, and bad input or a closed task is refused in plain words", () => {
    const s = setup();
    const id = s.add("stale", "todo");
    fails(() => s.api.decide({ id, act: "keep", from: "in_progress", by: OWNER }), 409, /is todo now/);
    expect(getTask(s.db, id)!.status).toBe("todo");
    expect(s.db.query("SELECT 1 FROM task_holds").all()).toEqual([]);
    for (const until of [undefined, T0, T0 + 400 * DAY, T0 + 1.5]) fails(() => s.decide(id, "later", { until }), 400, /until must be/);
    fails(() => s.decide(id, "nope" as "keep"), 400, /act must be/);
    fails(() => s.api.decide({ id: 999, act: "keep", from: "todo", by: OWNER }), 404, /no task T-999/);
    fails(() => s.decide(s.add("finished", "done"), "keep"), 409, /is closed/);
  });

  test("not right yet opens finished work again", () => {
    const s = setup();
    const id = s.add("almost", "done");
    expect(s.decide(id, "reopen", { why: "button is missing" }).task.status).toBe("todo");
    expect(s.notes[0]).toContain("button is missing");
  });

  test("a long reason for not right yet reaches the manager whole", () => {
    const s = setup();
    const id = s.add("almost", "done");
    const why = "the button on the second page is missing ".repeat(8).trim();
    expect(s.decide(id, "reopen", { why }).task.status).toBe("todo");
    expect(s.notes[0]).toContain(why);
  });

  test("a move by something else voids the hold for good", () => {
    const s = setup();
    const id = s.add("older binary");
    s.decide(id, "later", { until: T0 + DAY });
    const move = (from: string, to: string) => {
      s.db.run("UPDATE tasks SET status = ? WHERE id = ?", [to, id]);
      s.db.run("INSERT INTO task_history (task_id, at, by, kind, field, old, new) VALUES (?, ?, 'owner:old', 'status', 'status', ?, ?)", [id, T0, from, to]);
    };
    move("backlog", "todo");
    move("todo", "backlog");
    expect(s.row(id).state).not.toBe("later");
    s.clock.now = T0 + DAY;
    s.api.returnDue();
    expect(getTask(s.db, id)!.status).toBe("backlog");
    expect(s.sent).toHaveLength(0);
  });

  test("Drive skips steps of a held or dropped request, and the closing list skips held requests", () => {
    const s = setup();
    const held = s.add("held parent");
    const dropped = s.add("dropped parent");
    s.add("held step", "todo", held);
    s.add("dropped step", "todo", dropped);
    const free = s.add("free one");
    s.decide(held, "keep");
    s.decide(dropped, "drop");
    expect(drivableTasks(s.db, MID).map((t) => t.id)).toEqual([free]);
    s.clock.now = T0 + 30 * DAY;
    const finish = startFinish({ db: s.db, host: s.host, now: () => s.clock.now, log: () => {}, since: T0 } as unknown as SyncCtx);
    expect(finish.asks().items.map((i) => i.id)).toEqual([free]);
  });

  test("the manager says why and cannot override the owner until the date he set has come", () => {
    const s = setup();
    const id = s.add("owner decided");
    fails(() => s.decide(id, "keep", { by: MGR }), 400, /why is required/);
    s.decide(id, "later", { until: T0 + DAY });
    for (const act of ["undo", "continue", "drop"] as const) fails(() => s.decide(id, act, { by: MGR, why: "my way" }), 409, /only he can change/);
    s.clock.now = T0 + DAY;
    expect(s.decide(id, "continue", { by: MGR, why: "the date came" }).decision).toMatchObject({ by: "manager", why: "the date came" });
    expect(s.sent).toHaveLength(0);
    const other = s.add("manager's own");
    s.decide(other, "keep", { by: MGR, why: "blocked on design" });
    expect(s.decide(other, "undo", { by: MGR, why: "unblocked" }).task.status).toBe("todo");
    fails(() => s.decide(other, "keep", { by: "manager:stranger", why: "x" }), 404, /not a task of your project/);
  });

  const mine = { by: MGR, why: "old and unused" };
  const snapshot = (db: Database) => JSON.stringify(["tasks", "task_history", "task_holds"].map((t) => db.query(`SELECT * FROM ${t}`).all()));
  const unchanged = (s: ReturnType<typeof setup>, fn: () => unknown, status: 400 | 404 | 409, text: RegExp) => {
    const before = snapshot(s.db);
    fails(fn, status, text);
    expect(snapshot(s.db)).toBe(before);
  };
  const madeByManager = (s: ReturnType<typeof setup>, title: string) =>
    upsertTask(s.db, { project: P, cwd: "/p", managerId: MID, scope: P, title, body: "", source: "manager", status: "todo" }, MGR, T0).task.id;

  test("a manager puts off a step; it comes back by itself with the task wording", () => {
    const s = setup();
    const step = s.add("a step", "todo", s.add("the request"));
    expect(s.decide(step, "later", { ...mine, until: T0 + DAY }).task.status).toBe("backlog");
    expect(holdOf(s.db, step)).toMatchObject({ by: MGR, until: T0 + DAY });
    s.clock.now = T0 + DAY;
    s.api.returnDue();
    expect(getTask(s.db, step)!.status).toBe("todo");
    expect(s.sent).toEqual([`[claude-manager] The task T-${step} "a step" was put off until now: it is back in todo. Continue it.`]);
  });

  test("a manager drops its own task, with itself and the reason in the history", () => {
    const s = setup();
    const id = madeByManager(s, "my own idea");
    expect(s.decide(id, "drop", mine).task.status).toBe("cancelled");
    expect(s.db.query("SELECT by, why FROM task_history WHERE task_id = ? AND field = 'decision'").all(id)).toEqual([{ by: MGR, why: "old and unused" }]);
    unchanged(s, () => s.decide(id, "drop", mine), 409, /is closed/);
  });

  test("undo gives a step its former status, and keep leaves a blocked step open and marked", () => {
    const s = setup();
    const parent = s.add("the request");
    const step = s.add("blocked step", "blocked", parent);
    const other = s.add("other step", "todo", parent);
    s.decide(step, "keep", mine);
    expect(getTask(s.db, step)!.status).toBe("backlog");
    expect(holdOf(s.db, step)).toMatchObject({ until: null, from_status: "blocked", by: MGR });
    s.decide(step, "undo", mine);
    expect(getTask(s.db, step)!.status).toBe("blocked");
    expect(holdOf(s.db, step)).toBeNull();
    s.decide(step, "drop", mine);
    expect([getTask(s.db, parent)!.status, getTask(s.db, other)!.status]).toEqual(["todo", "todo"]);
  });

  test("accept and reopen stay for requests; the owner's route stays on requests", () => {
    const s = setup();
    const step = s.add("finished step", "review", s.add("the request"));
    const only = /only for the owner's own requests.*continue.*tasks_close/;
    unchanged(s, () => s.decide(step, "reopen", mine), 400, only);
    unchanged(s, () => s.decide(step, "accept"), 400, only);
    unchanged(s, () => s.decide(step, "keep"), 400, /is not a request of the owner/);
  });

  test("documents and notes are refused for every act", () => {
    const s = setup();
    const plan = madeByManager(s, "a plan");
    s.db.run("UPDATE tasks SET kind = 'plan' WHERE id = ?", [plan]);
    const note = madeByManager(s, "a note");
    s.db.run("UPDATE tasks SET source = 'brain' WHERE id = ?", [note]);
    for (const id of [plan, note]) {
      for (const act of ["later", "keep", "continue", "drop", "reopen", "undo"] as const) {
        unchanged(s, () => s.decide(id, act, { ...mine, ...(act === "later" ? { until: T0 + DAY } : {}) }), 400, /is a document or note, not counted as work: there is nothing to decide\./);
      }
    }
  });

  test("a step under a request the owner put off or dropped cannot be continued or dropped by a manager", () => {
    const s = setup();
    for (const act of ["later", "keep", "drop"] as const) {
      const parent = s.add(`${act} by owner`);
      const step = s.add("step below", "blocked", parent);
      s.db.run("INSERT INTO task_runs (manager_id, run_key, task_id, role, wstatus, link, started_at) VALUES (?, ?, ?, 'coder', 'running', 'explicit', 1)", [MID, act, step]);
      s.decide(parent, act, act === "later" ? { until: T0 + DAY } : {});
      for (const no of ["continue", "drop"] as const) unchanged(s, () => s.decide(step, no, mine), 409, /the owner decided about/);
      expect(s.decide(step, "keep", mine).task.status).toBe("backlog");
    }
  });

  test("a step the owner is asked about can be put off or kept, not continued or dropped", () => {
    const s = setup();
    const parent = s.add("the request");
    const asked = s.add("asked step", "blocked", parent);
    s.db.run("INSERT INTO owner_questions (manager_id, project, task_id, text, asked_at) VALUES (?, ?, ?, 'Which one?', 1)", [MID, P, asked]);
    const his = s.add("his step", "blocked", parent);
    s.db.run("UPDATE tasks SET assignee_name = 'owner' WHERE id = ?", [his]);
    for (const id of [asked, his]) {
      for (const act of ["continue", "drop"] as const) unchanged(s, () => s.decide(id, act, mine), 409, /the owner is being asked about/);
      expect(s.decide(id, "later", { ...mine, until: T0 + DAY }).task.status).toBe("backlog");
      expect(s.decide(id, "keep", mine).task.status).toBe("backlog");
    }
  });

  test("a step of another project, or bad input, is refused and changes nothing", () => {
    const s = setup();
    const step = s.add("a step", "todo", s.add("the request"));
    unchanged(s, () => s.decide(step, "keep", { by: "manager:stranger", why: "x" }), 404, /not a task of your project/);
    unchanged(s, () => s.decide(step, "keep", { by: MGR }), 400, /why is required/);
    for (const until of [T0 - DAY, T0 + 400 * DAY]) unchanged(s, () => s.decide(step, "later", { ...mine, until }), 400, /until must be/);
    unchanged(s, () => s.api.decide({ id: 999, act: "keep", from: "todo", by: MGR, why: "x" }), 404, /no task T-999/);
  });

  test("request_decide reads the status itself and records the manager", async () => {
    const s = setup();
    const id = s.add("through the tool");
    const tool = requestTools({
      managerId: MID,
      call: async (r) => (r.verb === "tasks.get" ? { task: getTask(s.db, id) } : s.api.decide(r.args as TasksVerbs["tasks.decide"]["args"])),
    }).find((t) => t.name === "request_decide")!;
    const r = await tool.handler({ task: id, act: "later", until: new Date(T0 + DAY).toISOString(), why: "waiting for the design" });
    expect(r.isError).toBeFalsy();
    expect(s.row(id).decision).toMatchObject({ by: "manager", until: T0 + DAY });
    expect((await tool.handler({ task: id, act: "keep" })).isError).toBe(true);
  });
});

test("POST /api/tasks/:id/decide takes `by` from the server, not from the body", async () => {
  const calls: { verb: string; args: unknown }[] = [];
  const mod = makeTasksModule(async (r) => (calls.push(r), {}));
  const token = "t".repeat(64); // test-only token
  const post = (body: unknown) => mod.write!(
    new Request("http://localhost:4000/api/tasks/7/decide", { method: "POST", headers: { origin: "http://localhost:4000", "content-type": "application/json", "x-cm-token": token }, body: JSON.stringify(body) }),
    null as never, "/api/tasks/7/decide", { readOnly: false, token }, 4000,
  );
  expect(mod.isWrite!("POST", "/api/tasks/7/decide")).toBe(true);
  expect((await post({ act: "keep", from: "todo", by: MGR })).status).toBe(200);
  expect(calls).toEqual([{ verb: "tasks.decide", args: { id: 7, act: "keep", from: "todo", by: OWNER } }]);
  expect((await post({ act: "bogus", from: "todo" })).status).toBe(400);
});
