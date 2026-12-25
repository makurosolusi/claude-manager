// A reply to one task's part of an answer (docs/plans/chat-reply.md, Stage 4): what the host writes on that task, and how it is filed.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { replyBlock } from "../src/tasks/reply.line.ts";
import { AUTOFILE_QUIET_MS, HOST_FILER } from "../src/tasks/tasks.autofile.ts";
import { startTasks } from "../src/tasks/tasks.host.ts";
import { fileRows, listInbox, nudgeNote, uncapture } from "../src/tasks/tasks.inbox.ts";
import { getTask, listHistory, listTasks, upsertTask } from "../src/tasks/tasks.store.ts";
import { REQUEST_NUDGE_MS, type TaskStatus } from "../src/tasks/tasks.types.ts";
import { fakeReg, MID } from "./tasks.fixture.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const BY = "manager:11111111";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "tasks-reply-"));
  dirs.push(dir);
  let clock = 1_000_000_000;
  const changes: string[][] = [];
  const logs: string[] = [];
  const reg = fakeReg([{ id: MID, cwd: "/p", projectKey: "-p", brainKey: "-p", transcriptPath: null }]);
  const t = startTasks({ reg, log: (l) => logs.push(l), budgetPaused: () => false, dbPath: join(dir, "tasks.db"), now: () => clock, everyMs: 3_600_000, onChanged: (ids) => changes.push(ids) });
  t.dispose();
  const db = t.db!;
  const make = (o: { status?: TaskStatus; project?: string; source?: "owner" | "manager"; title?: string } = {}) =>
    upsertTask(db, { project: o.project ?? "-p", cwd: "/p", managerId: MID, title: o.title ?? "Export the report as a file", source: o.source ?? "owner", status: o.status ?? "in_progress" }, BY, clock).task.id;
  const block = (task?: number) => replyBlock({ id: "msg_01Ab", mine: false, at: null, text: "whole", part: "The export works now, see the menu.", ...(task ? { task } : {}) });
  const say = (uuid: string, text: string, channel: "web" | "telegram" | "backfill" = "web", question?: boolean) =>
    (t.handlers["tasks.capture"] as (a: unknown, c: unknown) => { captured: boolean })({ managerId: MID, uuid, text, channel, ...(question ? { question } : {}) }, {}).captured;
  const comments = (id: number) => listHistory(db, id).items.filter((h) => h.kind === "comment").reverse();
  /** The chat falls silent after a turn, then the host's ticker runs. */
  const settle = async (ms = AUTOFILE_QUIET_MS + 1) => {
    clock += 1000;
    t.turnEnded(MID);
    clock += ms;
    await t.tick();
  };
  return { db, reg, changes, logs, make, block, say, comments, settle, now: () => clock };
}

describe("his comment on the task", () => {
  test("his words without the block, once per message, the status as it was; an ok and a question count too", () => {
    const s = setup();
    const id = s.make();
    const text = `${s.block(id)}make the file name shorter`;
    expect([s.say("u1", text), s.say("u1", text)]).toEqual([true, false]); // the second is a retry
    expect([s.say("u2", `${s.block(id)}ok`), s.say("u3", `${s.block(id)}why is it slow?`, "telegram", true)]).toEqual([false, false]);
    expect(s.comments(id)).toMatchObject([
      { new: "make the file name shorter", why: "owner replied to this task", by: "owner:web", ref: "reply:u1" },
      { new: "ok", why: "owner replied to this task", by: "owner:web" },
      { new: "why is it slow?", why: "owner replied to this task", by: "owner:telegram" },
    ]);
    expect(getTask(s.db, id)!.status).toBe("in_progress");
    expect(s.changes).toContainEqual([MID]);
    expect(s.logs).toEqual([]);
  });

  test("long words are capped", () => {
    const s = setup();
    const id = s.make();
    s.say("u1", s.block(id) + "a".repeat(3000));
    expect(s.comments(id)[0]!.new).toHaveLength(2000);
  });

  test("a closed task keeps the comment and stays closed", async () => {
    const s = setup();
    const id = s.make({ status: "done" });
    s.say("u1", `${s.block(id)}please add a second sheet to it`);
    await s.settle();
    expect(s.comments(id)).toHaveLength(1);
    expect(getTask(s.db, id)!.status).toBe("done");
    // Filed as today: a new request of its own.
    expect(listTasks(s.db, { limit: 9 }).items.filter((x) => x.id !== id)).toMatchObject([{ title: "please add a second sheet to it", source: "owner" }]);
  });

  test("another project, an unknown number, a task that is no request, no task or an old message: nothing is written, the message is noted as ever", () => {
    const s = setup();
    const ids = [s.make({ project: "-q" }), 999, s.make({ source: "manager" }), undefined];
    ids.forEach((id, i) => expect(s.say(`u${i}`, `${s.block(id)}make the file name shorter`)).toBe(true));
    const own = s.make();
    expect(s.say("old", `${s.block(own)}make the file name shorter`, "backfill")).toBe(true);
    expect(s.db.query("SELECT 1 FROM task_history WHERE kind = 'comment'").all()).toEqual([]);
    expect(listInbox(s.db, {})).toHaveLength(5);
  });
});

describe("a message he took back", () => {
  test("one row says so after the comment, once; it is never nudged, filed or merged, not even when it is told again", async () => {
    const s = setup();
    const id = s.make();
    const text = `${s.block(id)}make the file name shorter`;
    s.say("u1", text);
    expect([uncapture(s.db, MID, "u1", s.now()), uncapture(s.db, MID, "u1", s.now())]).toEqual([true, false]);
    expect(s.say("u1", text)).toBe(false);
    await s.settle(REQUEST_NUDGE_MS + AUTOFILE_QUIET_MS);
    expect(s.comments(id)).toMatchObject([
      { new: "make the file name shorter", ref: "reply:u1" },
      { new: "owner took this message back", why: "owner took this message back", by: "host", ref: "reply:u1" },
    ]);
    expect(s.db.query("SELECT 1 FROM task_inbox").all()).toEqual([]);
    expect(listTasks(s.db, { limit: 9 }).items).toHaveLength(1);
    expect([s.reg.sent, s.reg.notes]).toEqual([[], []]);
  });

  test("an ok leaves the row too; a message that left no comment writes nothing", () => {
    const s = setup();
    const id = s.make();
    s.say("u1", `${s.block(id)}ok`);
    uncapture(s.db, MID, "u1", s.now());
    expect(s.comments(id).map((h) => h.new)).toEqual(["ok", "owner took this message back"]);
    s.say("u2", `${s.block()}make the file name shorter`);
    const before = s.db.query("SELECT COUNT(*) AS n FROM task_history").get();
    expect(uncapture(s.db, MID, "u2", s.now())).toBe(true);
    uncapture(s.db, MID, "never-seen", s.now());
    expect(s.db.query("SELECT COUNT(*) AS n FROM task_history").get()).toEqual(before);
  });
});

describe("filing", () => {
  test("the row keeps the block, and the note to the manager says about T-n with his words", () => {
    const s = setup();
    const id = s.make();
    s.say("u1", `${s.block(id)}make the file name shorter`);
    const rows = listInbox(s.db, {});
    expect(rows[0]!.text).toContain(`about T-${id}]`);
    expect(nudgeNote(rows)).toEndWith(`\n#${rows[0]!.id}: about T-${id}: make the file name shorter`);
  });

  test("nobody files it: the host merges it into the open task, with no second comment and no new task", async () => {
    const s = setup();
    const id = s.make();
    s.say("u1", `${s.block(id)}make the file name shorter`);
    await s.settle();
    expect(listInbox(s.db, { state: "merged" })).toMatchObject([{ taskId: id, filedBy: HOST_FILER }]);
    expect(s.comments(id).map((h) => h.new)).toEqual(["make the file name shorter"]);
    expect(listTasks(s.db, { limit: 9 }).items).toHaveLength(1);
  });

  test("a plain question is a question", async () => {
    const s = setup();
    const id = s.make();
    s.say("u1", `${s.block(id)}why is it slow?`);
    await s.settle();
    expect(listInbox(s.db, { state: "question" })).toHaveLength(1);
    expect(s.comments(id)).toHaveLength(1);
  });

  test("a manager's merge adds only what the task does not hold yet; into another task it adds the words there", () => {
    const s = setup();
    const [id, other] = [s.make(), s.make({ title: "Send the invoice by mail" })];
    s.say("u1", `${s.block(id)}make the file name shorter`);
    s.say("u2", "and put the date in it as well");
    fileRows({ db: s.db, now: s.now }, { ids: listInbox(s.db, {}).map((r) => r.id), action: "merge", into: id, by: BY });
    expect(s.comments(id).map((h) => [h.new, h.why])).toEqual([["make the file name shorter", "owner replied to this task"], ["and put the date in it as well", "owner request merged"]]);
    s.say("u3", `${s.block(id)}mail it to me every week`);
    fileRows({ db: s.db, now: s.now }, { ids: listInbox(s.db, {}).map((r) => r.id), action: "merge", into: other, by: BY });
    expect(s.comments(other)).toHaveLength(1);
  });
});
