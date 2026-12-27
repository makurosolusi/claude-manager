import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { matterBlock } from "../src/tasks/matter.line.ts";
import { closeTasks } from "../src/tasks/tasks.close.ts";
import { decisions } from "../src/tasks/tasks.decide.ts";
import { capture, fileRows } from "../src/tasks/tasks.inbox.ts";
import { ownerHandlers } from "../src/tasks/tasks.owner.ts";
import { rememberDone } from "../src/tasks/tasks.reopen.ts";
import { getTask, upsertRun, upsertTask } from "../src/tasks/tasks.store.ts";
import { fire, type SyncCtx, type TasksHost } from "../src/tasks/tasks.sync.ts";
import { addWishes, checkWishes, mustList, openWishes, settleWishes, type WishAnswer, wishesOf } from "../src/tasks/tasks.wishes.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const BY = "manager:m1";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "tasks-wishes-"));
  dirs.push(dir);
  const db = openTasksDb(join(dir, "tasks.db"));
  const add = (o: { project?: string; parentId?: number; kind?: "request"; status?: "todo" | "done" } = {}) =>
    upsertTask(db, { project: o.project ?? "-p", cwd: "/p", title: "Add a report page", source: "owner", status: o.status ?? "todo", ...(o.kind ? { kind: o.kind } : {}), ...(o.parentId ? { parentId: o.parentId } : {}) }, BY, 1).task.id;
  const say = (id: number, text: string) => {
    const row = capture(db, { managerId: "m1", project: "-p", cwd: "/p", uuid: crypto.randomUUID(), text, channel: "web" }, 1).id!;
    db.run("UPDATE task_inbox SET state = 'filed', task_id = ? WHERE id = ?", [id, row]);
  };
  return { db, add, say };
}

describe("checkWishes", () => {
  test("flattens spaces, masks secrets and keeps the same line once", () => {
    const [a, b] = checkWishes(["Dark\n  mode", "Dark mode", "use token=ghp_abcdefghijklmnopqrstuvwxyz0123456789"]);
    expect(a).toBe("Dark mode");
    expect(b).not.toContain("ghp_abcdefghij");
  });

  test.each([[[]], [["ok"]], [[5]], ["Dark mode"], [["x".repeat(161)]], [Array.from({ length: 13 }, (_, i) => `wish ${i}`)]])("refuses %p", (raw) => {
    expect(() => checkWishes(raw)).toThrow(/1 to 12 lines of 3 to 160 characters/);
  });
});

describe("mustList", () => {
  test("only a request without a list, with long words or two messages", () => {
    const s = setup();
    const short = s.add({ kind: "request" });
    s.say(short, "a".repeat(400));
    expect(mustList(s.db, short)).toBe(false);
    const long = s.add({ kind: "request" });
    s.say(long, "b".repeat(401));
    expect(mustList(s.db, long)).toBe(true);
    const two = s.add({ kind: "request" });
    s.say(two, "please fix the header");
    s.say(two, "and the footer as well");
    expect(mustList(s.db, two)).toBe(true);
    addWishes(s.db, two, ["Fix the header"], BY, 1);
    expect(mustList(s.db, two)).toBe(false);
    const step = s.add();
    s.say(step, "c".repeat(500));
    expect(mustList(s.db, step)).toBe(false);
  });
});

describe("a request that is sent back", () => {
  const MID = "m1";
  function sentBack() {
    const s = setup();
    const { db } = s;
    const clock = { now: 100 };
    const later = () => (clock.now += 10);
    const host = { list: () => [{ id: MID, cwd: "/p", projectKey: "-p" }], send: async () => undefined, workerControl: () => ({ note: async () => undefined }), workNow: () => ({ working: false }) } as unknown as TasksHost;
    const deps = { db, host, log: () => undefined, now: () => clock.now, budgetPaused: () => false };
    const id = s.add({ kind: "request" });
    const other = s.add();
    addWishes(db, id, ["Dark mode", "Bigger text", "Export"], BY, clock.now);
    const close = (as: "done" | "cancelled", wishes?: WishAnswer[]) => {
      later();
      closeTasks(deps, { managerId: MID, ids: [id], as, reason: "checked", ...(as === "done" ? { evidence: "a1b2c3d" } : {}), ...(wishes ? { wishes } : {}) });
    };
    const answers = (): WishAnswer[] => [{ n: 1, state: "done", note: "in the menu" }, { n: 2, state: "moved", to: other }, { n: 3, state: "dropped", note: "not wanted" }];
    const decide = (act: "reopen" | "continue" | "undo") => {
      later();
      decisions(deps).decide({ id, act, from: getTask(db, id)!.status, by: "owner:loopback" });
    };
    const merge = (text: string) => {
      later();
      const row = capture(db, { managerId: MID, project: "-p", cwd: "/p", uuid: crypto.randomUUID(), text: `${matterBlock({ task: id, name: "Add a report page", state: "done", left: 0, pieces: [{ id: "msg_1", mine: false, at: null, kind: "answer", text: "It is built." }] })}${text}`, channel: "web" }, clock.now).id!;
      fileRows(deps, { ids: [row], action: "merge", into: id, by: BY });
    };
    const drag = (to: "todo") => {
      later();
      ownerHandlers(deps)["tasks.status"]({ id, status: to, from: getTask(db, id)!.status, by: "owner:loopback" });
    };
    const states = () => wishesOf(db, id).map((w) => w.state);
    return { ...s, id, other, clock, later, deps, close, answers, decide, merge, drag, states };
  }

  test("not right yet opens done and dropped answers, not the moved one; Undo brings them back", () => {
    const s = sentBack();
    s.close("done", s.answers());
    const stored = wishesOf(s.db, s.id);
    s.decide("reopen");
    expect(s.states()).toEqual(["open", "moved", "open"]);
    expect(wishesOf(s.db, s.id).map((w) => w.note)).toEqual([null, `moved to T-${s.other}`, null]);
    expect(() => s.close("done")).toThrow(/without an answer: 1 "Dark mode", 3 "Export"/);
    s.decide("undo");
    expect(wishesOf(s.db, s.id)).toEqual(stored);
  });

  test("answers given after the second send-back are the ones that count", () => {
    const s = sentBack();
    s.close("done", s.answers());
    s.decide("reopen");
    s.close("done", [{ n: 1, state: "done" }, { n: 3, state: "done" }]);
    expect(s.states()).toEqual(["done", "moved", "done"]);
    s.decide("reopen");
    expect(s.states()).toEqual(["open", "moved", "open"]);
    s.close("done", [{ n: 1, state: "done" }, { n: 3, state: "done" }]);
    expect(getTask(s.db, s.id)!.status).toBe("done");
  });

  test("words merged into a done request leave the old answers; only the new line is open", () => {
    const s = sentBack();
    s.close("done", s.answers());
    s.merge("also print it");
    expect(getTask(s.db, s.id)!.status).toBe("todo");
    expect(s.states()).toEqual(["done", "moved", "dropped", "open"]);
  });

  test("the same words about a done request are a new open wish, which a close by text settles", () => {
    const s = sentBack();
    s.close("done", [{ n: 1, state: "done" }, { n: 2, state: "done" }, { n: 3, state: "done" }]);
    s.merge("Export");
    expect(wishesOf(s.db, s.id).map((w) => [w.n, w.text, w.state])).toEqual([[1, "Dark mode", "done"], [2, "Bigger text", "done"], [3, "Export", "done"], [4, "Export", "open"]]);
    expect(() => s.close("done")).toThrow(/without an answer: 4 "Export"/);
    s.close("done", [{ text: "Export", state: "done" }]);
    expect(s.states()).toEqual(["done", "done", "done", "done"]);
  });

  test("an open wish is not added twice, by merge or by a list", () => {
    const s = sentBack();
    s.merge("Export");
    addWishes(s.db, s.id, ["Export", "Print", "Print"], BY, s.later());
    expect(wishesOf(s.db, s.id).map((w) => w.text)).toEqual(["Dark mode", "Bigger text", "Export", "Print"]);
  });

  test("a close by the text of an answered wish is refused and adds no line", () => {
    const s = sentBack();
    settleWishes(s.db, s.id, [{ n: 3, state: "done" }], BY, s.later());
    expect(() => settleWishes(s.db, s.id, [{ text: "Export", state: "done" }], BY, s.later())).toThrow("wish 3 is answered already");
    expect(wishesOf(s.db, s.id)).toHaveLength(3);
  });

  test("words merged into a full list are kept past the limit", () => {
    const s = sentBack();
    addWishes(s.db, s.id, Array.from({ length: 9 }, (_, i) => `Part ${i}`), BY, s.later());
    s.merge("one more thing");
    expect(wishesOf(s.db, s.id).at(-1)).toMatchObject({ n: 13, text: "one more thing", state: "open" });
  });

  test.each(["merge", "continue"] as const)("a cancelled request opened by %s has its dropped wish open again", (how) => {
    const s = sentBack();
    s.later();
    settleWishes(s.db, s.id, [{ n: 3, state: "dropped", note: "not wanted" }], BY, s.clock.now);
    s.close("cancelled");
    if (how === "merge") s.merge("please do it after all");
    else s.decide("continue");
    expect(s.states()[2]).toBe("open");
  });

  test("dragging the done card back opens the answers", () => {
    const s = sentBack();
    s.close("done", s.answers());
    s.drag("todo");
    expect(s.states()).toEqual(["open", "moved", "open"]);
  });

  test("a late follow-up of a helper leaves the answers", async () => {
    const s = sentBack();
    s.close("done", s.answers());
    s.later();
    upsertRun(s.db, { managerId: MID, runKey: "run-1", taskId: s.id, agentId: null, name: null, role: "coder", model: null, wstatus: "running", link: "explicit", rid: null, startedAt: s.clock.now, resumedAt: s.clock.now });
    const ctx = { ...s.deps, git: {}, record: () => null, brainDone: () => undefined, since: 0, reviewChecked: new Map() } as unknown as SyncCtx;
    await rememberDone(ctx, s.id, () => fire(ctx, s.id, { kind: "launch", runKey: "run-1", role: "coder" }, "host"));
    expect(getTask(s.db, s.id)!.status).toBe("in_progress");
    expect(s.states()).toEqual(["done", "moved", "dropped"]);
  });

  test("a request without wishes stays without", () => {
    const s = sentBack();
    const bare = s.add({ kind: "request", status: "done" });
    expect(wishesOf(s.db, bare)).toEqual([]);
  });
});

describe("settleWishes", () => {
  test("keeps state, note, where it moved, by and time; a text adds a wish and settles it", () => {
    const s = setup();
    const id = s.add({ kind: "request" });
    const other = s.add();
    addWishes(s.db, id, ["Dark mode", "Bigger text"], BY, 1);
    settleWishes(s.db, id, [{ n: 1, state: "done" }, { n: 2, state: "moved", to: other }, { text: "Export", state: "dropped", note: "not needed" }], BY, 9);
    expect(wishesOf(s.db, id)).toEqual([
      { n: 1, text: "Dark mode", state: "done", note: null, at: 9, by: BY },
      { n: 2, text: "Bigger text", state: "moved", note: `moved to T-${other}`, at: 9, by: BY },
      { n: 3, text: "Export", state: "dropped", note: "not needed", at: 9, by: BY },
    ]);
    expect(openWishes(s.db, id)).toEqual([]);
    expect(() => settleWishes(s.db, id, [{ n: 1, state: "done" }], BY, 10)).toThrow("wish 1 is answered already");
  });

  test("each wrong answer is refused with its own sentence", () => {
    const s = setup();
    const id = s.add({ kind: "request" });
    const step = s.add({ parentId: id });
    const closed = s.add({ status: "done" });
    const foreign = s.add({ project: "-other" });
    addWishes(s.db, id, ["Dark mode", "Bigger text"], BY, 1);
    const run = (...a: Parameters<typeof settleWishes>[2][number][]) => () => s.db.transaction(() => settleWishes(s.db, id, a, BY, 2))();
    expect(run({ n: 1, state: "dropped" })).toThrow("dropped without a reason");
    expect(run({ n: 1, state: "moved" })).toThrow("moved without `to`");
    expect(run({ n: 1, state: "moved", to: closed })).toThrow("it is done");
    expect(run({ n: 1, state: "moved", to: foreign })).toThrow("another project");
    expect(run({ n: 1, state: "moved", to: id })).toThrow("this request or a step of it");
    expect(run({ n: 1, state: "moved", to: step })).toThrow("this request or a step of it");
    expect(run({ n: 7, state: "done" })).toThrow("has no wish 7");
    expect(run({ n: 1, state: "done" }, { n: 1, state: "done" })).toThrow("answered twice");
    expect(run({ state: "done" })).toThrow("either `n` or `text`");
    expect(openWishes(s.db, id)).toHaveLength(2);
  });
});
