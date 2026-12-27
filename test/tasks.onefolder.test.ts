import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OWNER_ASSIGNEE } from "../src/host/drive.rules.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import type { NeedsVerbs } from "../src/needs/needs.types.ts";
import { startQuestions } from "../src/tasks/questions.host.ts";
import { addQuestion, everyOpenQuestion, getQuestion } from "../src/tasks/questions.store.ts";
import type { AdoptChat } from "../src/tasks/tasks.adopt.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { holdOf } from "../src/tasks/tasks.decide.ts";
import { startTasks } from "../src/tasks/tasks.host.ts";
import { getTask, type NewTask, upsertRun, upsertTask } from "../src/tasks/tasks.store.ts";
import type { TasksVerbs } from "../src/tasks/tasks.verbs.types.ts";
import { fakeReg } from "./tasks.fixture.ts";
import { useTempHome } from "./test.home.ts";

// The wiring of one folder, one project and of work whose chat was removed (docs/plans/nothing-forgotten-t2061.md, package F).
useTempHome();
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const NOW = 1_800_000_000_000;
const OWNER = "owner:loopback";
const DAY = 86_400_000;
/** Two spellings are one folder only on a disk that folds letter case. */
const probe = mkdtempSync(join(tmpdir(), "onefolder-case-"));
dirs.push(probe);
const foldsCase = existsSync(probe.replace("onefolder", "ONEFOLDER"));

/** A real folder `proj` with chats, the same folder spelled `PROJ`, and a board; `start` is one life of the host. */
function setup(ids: readonly string[] = ["pin", "new"]) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "tasks-onefolder-")));
  dirs.push(top);
  const [cwd, other] = [join(top, "proj"), join(top, "PROJ")];
  mkdirSync(cwd);
  const state = join(top, "state");
  const dbPath = join(state, "tasks.db");
  const [W, L] = [projectKeyOf(cwd), projectKeyOf(other)];
  const chat = (id: string, o: Partial<AdoptChat> = {}) => ({ id, cwd, projectKey: W, brainKey: W, transcriptPath: null, mode: "chat" as const, pinned: id === "pin", createdAt: "2026-12-01T00:00:00.000Z", ...o });
  const chats = ids.map((id) => chat(id));
  const reg = fakeReg(chats);
  const logs: string[] = [];
  const changed: string[][] = [];
  const add = (half: "W" | "L", managerId: string | null, o: Partial<NewTask> = {}) => {
    const db = openTasksDb(dbPath);
    try {
      return upsertTask(db, { project: half === "W" ? W : L, cwd: half === "W" ? cwd : other, title: "x", source: "manager", managerId, ...o }, "host", NOW - DAY).task.id;
    } finally {
      db.close();
    }
  };
  const start = () => {
    const t = startTasks({ reg, chats: () => chats, log: (l) => void logs.push(l), onChanged: (c) => void changed.push(c), budgetPaused: () => false, dbPath, now: () => NOW, everyMs: 3_600_000 });
    t.dispose();
    const db = t.db!;
    const call = <V extends keyof TasksVerbs>(v: V, a: TasksVerbs[V]["args"]) => (t.handlers[v] as (x: unknown, c: unknown) => TasksVerbs[V]["result"])(a, {});
    const questions = startQuestions({ db, reg: { ...reg, list: () => chats, inMessageTurn: () => false }, adopt: t.adopt, budgetPaused: () => false, log: (l) => void logs.push(l), now: () => NOW, later: () => undefined });
    const changes = () => db.query<{ n: number }, []>("SELECT total_changes() AS n").get()!.n;
    return { ...t, db, call, questions, changes };
  };
  const remove = (id: string) => void chats.splice(chats.findIndex((c) => c.id === id), 1);
  return { cwd, other, W, L, state, chat, chats, reg, logs, changed, add, start, remove, copy: join(state, "tasks.db.before-merge") };
}
const projects = (h: { db: NonNullable<ReturnType<typeof startTasks>["db"]> }) => h.db.query<{ p: string }, []>("SELECT DISTINCT project AS p FROM tasks").all().map((r) => r.p);

describe.skipIf(!foldsCase)("one folder in two spellings", () => {
  test("the first start folds it onto one project, says so once and keeps one copy; the second writes nothing", () => {
    const s = setup();
    const ids = [s.add("W", "pin"), s.add("L", "pin"), s.add("L", null, { status: "done" })];
    const h = s.start();
    expect(projects(h)).toEqual([s.W]);
    expect(h.db.query<{ id: number }, []>("SELECT id FROM tasks ORDER BY id").all().map((r) => r.id)).toEqual(ids);
    expect(s.logs).toEqual([`tasks: merged ${s.L} into ${s.W}: 2 tasks, 0 messages, 0 questions, 0 news, 0 double`]);
    const made = statSync(s.copy);
    h.db.close();

    s.logs.length = 0;
    const again = s.start();
    expect(again.changes()).toBe(0);
    expect(s.logs).toEqual([]);
    expect(statSync(s.copy)).toMatchObject({ ino: made.ino, mtimeMs: made.mtimeMs });
  });

  test("no copy possible: nothing is merged, one line says why, and tasks work", async () => {
    const s = setup();
    s.add("W", "pin");
    s.add("L", "pin");
    writeFileSync(s.copy, "not a database");
    const h = s.start();
    expect(projects(h).toSorted()).toEqual([s.W, s.L].toSorted());
    expect(s.logs).toHaveLength(1);
    expect(s.logs[0]).toStartWith("tasks: folders not merged, the copy of the database failed: ");
    await h.tick();
    expect(s.logs).toHaveLength(1);
    expect(h.call("tasks.create", { cwd: s.cwd, title: "still works", by: OWNER }).task.project).toBe(s.W);
  });

  test("a filter with the old key finds the rows of the merged project", () => {
    const s = setup();
    s.add("W", "pin");
    const asked = s.add("L", "pin", { title: "build the page", source: "owner", kind: "request", extId: "req:1" });
    const h = s.start();
    h.call("tasks.capture", { managerId: "pin", uuid: "u1", text: "please build the other page too", channel: "web" });
    const both = <T>(read: (project: string) => T): T => {
      const got = read(s.L);
      expect(got).toEqual(read(s.W));
      return got;
    };
    expect(both((project) => h.call("tasks.list", { project }).items)).toHaveLength(2);
    expect(both((project) => h.call("tasks.hanging", { project }).rows)).toHaveLength(2);
    expect(both((project) => h.call("tasks.analytics", { since: 0, project }).tasks)).toHaveLength(2);
    expect(both((project) => h.call("tasks.inbox", { project }).items)).toHaveLength(1);
    upsertRun(h.db, { managerId: "pin", runKey: "k", taskId: asked, agentId: "a", name: null, role: "coder", model: null, wstatus: "completed", link: "explicit", rid: null, commits: [], evidence: null, startedAt: NOW - 60_000 });
    h.db.run("UPDATE task_runs SET ended_at = ?", [NOW - 1000]);
    h.db.run("UPDATE tasks SET status = 'done', done_at = ? WHERE id = ?", [NOW - 1000, asked]);
    expect(both((project) => h.call("tasks.usual", { project }).samples)).toHaveLength(1);
  });

  test("a task or card made in the other spelling joins the project, and a chat with the old key may close its tasks and ask about them", async () => {
    const s = setup();
    const id = s.add("W", "pin");
    s.add("L", "pin");
    const h = s.start();
    expect(h.call("tasks.create", { cwd: s.other, title: "typed the other way", by: OWNER }).task.project).toBe(s.W);
    expect(h.call("tasks.doc.new", { cwd: s.other, kind: "plan", title: "Other way" }).task.project).toBe(s.W);
    s.chats.push({ ...s.chat("late"), cwd: s.other, projectKey: s.L });
    const ask = h.questions.handlers["questions.ask"] as unknown as (a: NeedsVerbs["questions.ask"]["args"]) => Promise<NeedsVerbs["questions.ask"]["result"]>;
    expect((await ask({ managerId: "late", taskId: id, question: "Which colour?", because: "only-you-know", tried: "looked in the notes" })).question.managerId).toBe("late");
    expect(h.db.query("SELECT project FROM owner_questions").all()).toEqual([{ project: s.W }]);
    expect(h.call("tasks.close", { managerId: "late", ids: [id], as: "cancelled", reason: "no longer wanted" } as TasksVerbs["tasks.close"]["args"]).tasks).toHaveLength(1);
  });
});

// A missing table is made again when the database opens, so only a damaged one is still broken when the folders are folded.
test.each([
  ["missing", "DROP TABLE central_news", []],
  ["damaged", "ALTER TABLE central_news RENAME COLUMN project_key TO lost", ["tasks: folding folders onto one project failed: no such column: project_key"]],
])("a %s news table at the start: the host starts and tasks work", async (_, broken, lines) => {
  const s = setup();
  s.add("W", "pin");
  const db = openTasksDb(join(s.state, "tasks.db"));
  db.run(broken);
  db.close();
  const h = s.start();
  await h.tick();
  expect(s.logs).toEqual(lines);
  expect(h.call("tasks.create", { cwd: s.cwd, title: "still works", by: OWNER }).task.project).toBe(s.W);
  expect(h.call("tasks.list", { project: s.W }).items).toHaveLength(2);
});

describe("work of a removed chat", () => {
  test("its question and open tasks go to the pinned chat before the question sweep; the question stays open, done work stays", async () => {
    const s = setup(["pin", "new", "gone"]);
    const open = [s.add("W", "gone"), s.add("W", "gone")];
    const done = s.add("W", "gone", { status: "done" });
    const h = s.start();
    const q = addQuestion(h.db, { managerId: "gone", project: s.W, taskId: open[0]!, text: "Which colour?", recommend: null, options: [], source: "tool", askedAt: NOW }).id;
    await h.questions.tick();
    expect(s.logs).toEqual([]);

    s.remove("gone");
    await h.questions.tick();
    expect(getQuestion(h.db, q)).toMatchObject({ managerId: "pin", state: "open" });
    expect(open.map((id) => getTask(h.db, id)!.managerId)).toEqual(["pin", "pin"]);
    expect(getTask(h.db, done)!.managerId).toBe("gone");
    expect(s.logs).toEqual(["tasks: 3 open rows of removed chats went to a living chat of their project"]);
    expect(s.changed).toEqual([[]]);
    expect([...s.reg.sent, ...s.reg.notes, ...s.reg.held]).toEqual([]);
  });

  test("the start and each tick do it too, and a second time says nothing", async () => {
    const s = setup();
    const first = s.add("W", "gone");
    const h = s.start();
    expect(getTask(h.db, first)!.managerId).toBe("pin");
    const second = upsertTask(h.db, { project: s.W, cwd: s.cwd, title: "y", source: "manager", managerId: "gone-too" }, "host", NOW).task.id;
    await h.tick();
    expect(getTask(h.db, second)!.managerId).toBe("pin");
    await h.tick();
    expect(s.logs).toHaveLength(2);
  });

  test("the only chat of a project is removed: as before, its tasks stay and its question closes", async () => {
    const s = setup(["only"]);
    const id = s.add("W", "only");
    const h = s.start();
    const q = addQuestion(h.db, { managerId: "only", project: s.W, taskId: id, text: "Which colour?", recommend: null, options: [], source: "tool", askedAt: NOW }).id;
    s.remove("only");
    await h.tick();
    await h.questions.tick();
    expect(getTask(h.db, id)).toMatchObject({ managerId: "only", status: "todo" });
    expect(getQuestion(h.db, q)).toMatchObject({ state: "closed", why: "the chat was removed" });
    expect(s.logs).toEqual([]);
  });

  test("moving it failed: no question is closed that could still move", async () => {
    const s = setup(["pin", "gone"]);
    const h = s.start();
    addQuestion(h.db, { managerId: "gone", project: s.W, taskId: null, text: "Which colour?", recommend: null, options: [], source: "tool", askedAt: NOW });
    s.remove("gone");
    h.db.run("CREATE TRIGGER no BEFORE UPDATE OF manager_id ON owner_questions BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    await h.questions.tick();
    expect(everyOpenQuestion(h.db)).toHaveLength(1);
    expect(s.logs).toEqual(["tasks: giving work of removed chats a living one failed: disk full"]);
    h.db.run("DROP TRIGGER no");
    await h.questions.tick();
    expect(everyOpenQuestion(h.db).map((x) => x.managerId)).toEqual(["pin"]);
  });

  test("a put-off task and one waiting on him move and stay as they were", async () => {
    const s = setup(["pin", "gone"]);
    const later = s.add("W", "gone", { source: "owner", kind: "request", extId: "req:1" });
    const his = s.add("W", "gone", { status: "blocked", assigneeName: OWNER_ASSIGNEE });
    const h = s.start();
    h.call("tasks.decide", { id: later, act: "later", from: "todo", until: NOW + DAY, by: OWNER });
    const before = [getTask(h.db, later)!, getTask(h.db, his)!];
    const hold = holdOf(h.db, later);
    expect(hold).not.toBeNull();
    s.remove("gone");
    await h.tick();
    expect([getTask(h.db, later), getTask(h.db, his)]).toEqual(before.map((t) => ({ ...t, managerId: "pin" })));
    expect(holdOf(h.db, later)).toEqual(hold);
    const turns = new Map(h.call("tasks.hanging", { managerId: "pin" }).rows.map((r) => [r.id, r.turn]));
    expect([turns.get(later), turns.get(his)]).toEqual(["until", "owner"]);
  });

  test("an idle tick writes no row of 2,000", async () => {
    const s = setup();
    const h = s.start();
    h.db.transaction(() => {
      for (let i = 0; i < 2000; i++) upsertTask(h.db, { project: s.W, cwd: s.cwd, title: `t${i}`, source: "manager", managerId: i % 2 ? "pin" : "new", status: i % 4 ? "done" : "todo" }, "host", NOW);
    })();
    await h.tick();
    await h.questions.tick();
    const was = h.changes();
    const at = performance.now();
    await h.tick();
    await h.questions.tick();
    if (process.env.ONEFOLDER_TIMES) console.log(`idle tick over 2,000 rows: ${(performance.now() - at).toFixed(1)} ms`);
    expect(h.changes()).toBe(was);
  });
});
