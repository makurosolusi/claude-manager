import type { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { startBoard, type BoardReg } from "../src/board/board.host.ts";
import type { Board } from "../src/board/board.types.ts";
import { requestDetail, requestsPage } from "../src/board/requests.host.ts";
import { CliError, REASON_STATUS } from "../src/cli.error.ts";
import { insertProof } from "../src/proofs/proofs.store.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { decidePlan } from "../src/server/tasks.api.write.ts";
import { decisions } from "../src/tasks/tasks.decide.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { capture, fileRows } from "../src/tasks/tasks.inbox.ts";
import { requestTools } from "../src/tasks/tasks.mcp.ts";
import { addHistory, applyStep, endRun, getTask, updateFields, upsertRun, upsertTask } from "../src/tasks/tasks.store.ts";
import type { TasksHost } from "../src/tasks/tasks.sync.ts";
import type { TaskStatus } from "../src/tasks/tasks.types.ts";
import type { TasksVerbs } from "../src/tasks/tasks.verbs.types.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const MID = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
const P = "-p";
const T0 = Date.parse("2026-12-20T12:00:00Z"); // test-only
const HOUR = 3_600_000;
const OWNER = "owner:loopback";
const MGR = `manager:${MID}`;
let n = 0;

function setup() {
  const db: Database = openTasksDb(join(home.app, `moved${n++}`, "tasks.db"));
  const clock = { now: T0 };
  const sent: string[] = [];
  const notes: string[] = [];
  const manager = { id: MID, cwd: "/p", brainKey: "bk", projectKey: P, status: "working" } as ManagerRecord;
  const host = {
    list: () => [manager],
    send: async (_id: string, text: string) => void sent.push(text),
    workerControl: () => ({ note: async (text: string) => void notes.push(text) }),
    workNow: () => ({ working: false, last: "", shells: [] }),
  } as unknown as TasksHost;
  const api = decisions({ db, host, log: () => {}, now: () => clock.now, budgetPaused: () => false });
  const add = (title: string, status: TaskStatus = "todo", parentId: number | null = null) => {
    const t = upsertTask(db, { project: P, cwd: "/p", managerId: MID, scope: P, title, body: "", source: "owner", status, parentId }, OWNER, clock.now).task;
    db.run("UPDATE tasks SET kind = 'request' WHERE id = ? AND parent_id IS NULL", [t.id]);
    return t.id;
  };
  const decide = (id: number, act: TasksVerbs["tasks.decide"]["args"]["act"], by = OWNER, extra: Partial<TasksVerbs["tasks.decide"]["args"]> = {}) =>
    api.decide({ id, act, from: getTask(db, id)!.status, by, ...extra });
  const step = (id: number, status: TaskStatus, at: number) => {
    const t = getTask(db, id)!;
    applyStep(db, t, { status, why: null, history: [{ kind: "status", field: "status", old: t.status, new: status }] }, "host", at);
  };
  const run = (taskId: number, key: string, startedAt: number) =>
    upsertRun(db, { managerId: MID, runKey: key, taskId, agentId: null, name: null, role: "coder", model: null, wstatus: "running", link: "explicit", rid: null, startedAt });
  const row = (id: number) => requestsPage(db, () => null, { project: P, tz: "UTC" }, clock.now).days.flatMap((d) => d.rows).find((r) => r.id === id)!;
  return { db, clock, sent, notes, manager, host, add, decide, step, run, row };
}

const fails = (fn: () => unknown, status: 400 | 409, text: RegExp) => {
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

describe("movedAt of a request", () => {
  test("a rename, a priority, a changed why and a comment are not movement", () => {
    const s = setup();
    const id = s.add("leave me lying");
    s.clock.now = T0 + HOUR;
    updateFields(s.db, id, { title: "a new name for it", priority: 0 }, OWNER, s.clock.now);
    s.db.run("UPDATE tasks SET why = 'something', updated_at = ? WHERE id = ?", [s.clock.now, id]);
    addHistory(s.db, id, { kind: "comment", why: "upkeep", new: "note" }, "host", s.clock.now);
    expect(s.row(id)).toMatchObject({ askedAt: T0, movedAt: T0, priority: 0 });
  });

  test("a run start and end, and a step's status change, move it", () => {
    const s = setup();
    const id = s.add("watch me move");
    const child = s.add("one step of it", "todo", id);
    s.run(child, "r1", T0 + HOUR);
    expect(s.row(id).movedAt).toBe(T0 + HOUR);
    endRun(s.db, MID, "r1", { outcome: "partial", endedAt: T0 + 2 * HOUR, tokens: null });
    expect(s.row(id).movedAt).toBe(T0 + 2 * HOUR);
    s.step(child, "review", T0 + 3 * HOUR);
    expect(s.row(id).movedAt).toBe(T0 + 3 * HOUR);
  });

  test("his newest message and a decision on a held request move it", () => {
    const s = setup();
    const say = (uuid: string, at: number) => capture(s.db, { managerId: MID, project: P, cwd: "/p", uuid, text: "please add the export", channel: "web" }, at).id!;
    const first = say("u1", T0 - HOUR);
    const id = fileRows({ db: s.db, now: () => T0 }, { ids: [first], action: "task", title: "add the export button", force: true, by: MGR }).task!.id;
    fileRows({ db: s.db, now: () => T0 }, { ids: [say("u2", T0 + HOUR)], action: "merge", into: id, by: MGR });
    expect(s.row(id)).toMatchObject({ askedAt: T0 - HOUR, movedAt: T0 + HOUR });
    s.clock.now = T0 + 2 * HOUR;
    s.decide(id, "keep");
    s.clock.now = T0 + 3 * HOUR;
    s.decide(id, "keep"); // already in backlog: a decision row and no status row
    expect(s.row(id)).toMatchObject({ state: "kept", movedAt: T0 + 3 * HOUR });
  });

  test("a shared proof is movement of its task, and of the request whose step it is", () => {
    const s = setup();
    const id = s.add("show me the new header");
    const step = s.add("draw it", "todo", id);
    const share = (taskId: number, at: number) => insertProof(s.db, {
      taskId, managerId: MID, kind: "picture", caption: "the header", beforeFile: null, beforeAt: null, afterFile: "/p/after.webp", afterAt: at,
      width: 10, height: 10, bytes: 1, at, source: "test", posterFile: null, ms: null,
    });
    s.clock.now = T0 + 3 * HOUR;
    share(id, T0 + HOUR);
    expect(s.row(id).movedAt).toBe(T0 + HOUR);
    share(step, T0 + 2 * HOUR);
    expect(s.row(id).movedAt).toBe(T0 + 2 * HOUR);
  });

  test("an unfiled message has not moved since he asked", () => {
    const s = setup();
    capture(s.db, { managerId: MID, project: P, cwd: "/p", uuid: "u1", text: "fix the header please", channel: "web" }, T0);
    s.clock.now = T0 + HOUR;
    const [only] = requestsPage(s.db, () => null, { project: P, tz: "UTC" }, s.clock.now).days[0]!.rows;
    expect(only).toMatchObject({ askedAt: T0, movedAt: T0 });
    expect(only!.priority).toBeUndefined();
  });

  test("a status change older than a whole page of field rows is still found", () => {
    const s = setup();
    const id = s.add("a long history");
    s.step(id, "in_progress", T0 + HOUR);
    for (let i = 0; i < 300; i++) addHistory(s.db, id, { kind: "field", field: "title", old: "a", new: "b" }, OWNER, T0 + 2 * HOUR);
    expect(s.row(id).movedAt).toBe(T0 + HOUR);
  });
});

describe("times of board steps", () => {
  test("every step says when it was made and last moved, read in one query", async () => {
    const s = setup();
    const still = s.add("nobody touched this");
    const moved = s.add("this one moved");
    s.step(moved, "in_progress", T0 + HOUR);
    s.run(moved, "r1", T0 + 2 * HOUR);
    updateFields(s.db, still, { title: "renamed since then" }, OWNER, T0 + 3 * HOUR);
    const reg: BoardReg = { list: () => [s.manager], workerList: () => [], approvalsOf: () => [], workNow: () => ({ working: false, last: "", shells: [] }) };
    const queries: string[] = [];
    const counted = new Proxy(s.db, {
      get(db, key) {
        const value = Reflect.get(db, key) as unknown;
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          if (key === "query" && String(args[0]).includes("WITH ids AS")) queries.push(String(args[0]));
          return (value as (...a: unknown[]) => unknown).apply(db, args);
        };
      },
    });
    const board = startBoard({ reg, db: counted, log: () => {}, now: () => T0 + 4 * HOUR });
    const got = (await board.handlers.board!({ managerId: MID }, undefined as never)) as Board;
    expect(got.steps.map((x) => [x.id, x.createdAt, x.movedAt])).toEqual([[`T-${moved}`, T0, T0 + 2 * HOUR], [`T-${still}`, T0, T0]]);
    expect(queries).toHaveLength(1);
  });
});

describe("accept", () => {
  test("the owner closes work in review, keeps the unverified flag, tells the manager without waking it, and can undo", () => {
    const s = setup();
    const id = s.add("check my result", "review");
    s.db.run("UPDATE tasks SET why = 'no test run', unverified = 1 WHERE id = ?", [id]);
    s.clock.now = T0 + HOUR;
    const done = s.decide(id, "accept");
    expect(done.task).toMatchObject({ status: "done", result: "closed_by_you", why: null, unverified: true, doneAt: T0 + HOUR });
    expect(s.row(id)).toMatchObject({ state: "done", result: "closed_by_you", movedAt: T0 + HOUR, decision: { act: "accept", by: "owner" } });
    expect(s.sent).toHaveLength(0);
    expect(s.notes).toEqual([`[claude-manager] Owner accepted the result of T-${id} "check my result" (now done).`]);
    s.decide(id, "undo");
    expect(getTask(s.db, id)).toMatchObject({ status: "review", why: "no test run", unverified: true, result: null, doneAt: null });
    expect(requestDetail(s.db, () => null, id, s.clock.now).decisions).toBeUndefined();
    expect(s.row(id).decision).toBeUndefined();
  });

  test("it stops standing once the request left done, and his Accept cancels the open step", () => {
    const s = setup();
    const id = s.add("accept with steps", "review");
    const open = s.add("still to do", "todo", id);
    s.decide(id, "accept");
    expect(getTask(s.db, open)!.status).toBe("cancelled");
    expect(s.row(id)).toMatchObject({ state: "done", done: 1, total: 1 });
    s.step(id, "in_progress", T0 + HOUR);
    expect(s.row(id).decision).toBeUndefined();
    s.step(id, "done", T0 + 2 * HOUR);
    expect(s.decide(id, "reopen").task.status).toBe("todo");
  });

  test("refused from any other status, and for a manager", () => {
    const s = setup();
    for (const status of ["backlog", "todo", "in_progress", "blocked", "done", "cancelled"] as const) {
      const id = s.add(`not ready ${status}`, status);
      fails(() => s.decide(id, "accept"), 409, /only work that is waiting to be checked/);
      expect(getTask(s.db, id)!.status).toBe(status);
    }
    const id = s.add("mine to judge", "review");
    fails(() => s.decide(id, "accept", MGR, { why: "looks fine" }), 400, /only the owner can accept/);
    expect(getTask(s.db, id)!.status).toBe("review");
  });

  test("the page's route takes it, the manager's tool does not", async () => {
    expect(decidePlan(1, { act: "accept", from: "review" }, OWNER)).toMatchObject({ verb: "tasks.decide", args: { act: "accept", by: OWNER } });
    let calls = 0;
    const tool = requestTools({ managerId: MID, call: async () => ({ calls: calls++ }) } as never).find((t) => t.name === "request_decide")!;
    const out = await tool.handler({ task: 1, act: "accept", why: "looks fine" } as never);
    expect(JSON.stringify(out)).toContain("act must be one of");
    expect(JSON.stringify(tool.inputSchema)).not.toContain("accept");
    expect(calls).toBe(0);
  });
});
