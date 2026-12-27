import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { openSnapshotPath, readOpenSnapshot } from "../src/tasks/tasks.open.ts";
import { HostCallError } from "../src/host/host.client.ts";
import { REASON_STATUS } from "../src/cli.error.ts";
import { makeTasksModule } from "../src/server/tasks.api.ts";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { titleText } from "../src/control/message.mark.ts";
import { HOST_VERBS, SHUTDOWN_SAFE_VERBS } from "../src/host/host.types.ts";
import { startBoard, type BoardReg } from "../src/board/board.host.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { startTasks } from "../src/tasks/tasks.host.ts";
import type { Task } from "../src/tasks/tasks.types.ts";
import { REVIEW_CHECK_MS } from "../src/tasks/tasks.sync.ts";
import { getTask, listHistory, upsertTask } from "../src/tasks/tasks.store.ts";
import type { TasksVerbs } from "../src/tasks/tasks.verbs.types.ts";
import { callLine, fakeReg, MID, resultLine } from "./tasks.fixture.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function setup(paused = false) {
  const d = mkdtempSync(join(tmpdir(), "tasks-host-"));
  dirs.push(d);
  const reg = fakeReg([{ id: MID, cwd: "/tmp/proj", projectKey: "-tmp-proj", brainKey: "-tmp-proj", transcriptPath: null }]);
  const t = startTasks({ reg, log: () => undefined, budgetPaused: () => paused, dbPath: join(d, "tasks.db"), now: () => 1000, everyMs: 3_600_000 });
  t.dispose();
  const call = <V extends keyof TasksVerbs>(v: V, a: TasksVerbs[V]["args"]) => (t.handlers[v] as (x: unknown, c: unknown) => TasksVerbs[V]["result"])(a, {});
  return { ...t, db: t.db!, reg, call };
}
/** The HTTP status a verb call fails with. */
const status = (fn: () => unknown): number => {
  try {
    fn();
  } catch (err) {
    if (err instanceof CliError) return { invalid: 400, not_found: 404 }[err.reason as "invalid" | "not_found"] ?? 500;
    throw err;
  }
  return 200;
};
const by = "owner:loopback";
const flush = () => Bun.sleep(0);

describe("tasks.create", () => {
  test("writes the task and its history and sends the manager a task note", async () => {
    const s = setup();
    const { task } = s.call("tasks.create", { cwd: "/tmp/proj", managerId: MID, title: " Fix\tthe\x07 login ", body: "Steps\nhere", priority: 1, by });
    expect(task).toMatchObject({ id: 1, title: "Fix the login", body: "Steps\nhere", status: "todo", source: "owner", priority: 1, managerId: MID });
    expect(listHistory(s.db, 1).items.map((h) => [h.kind, h.by])).toEqual([["created", by]]);
    await flush();
    expect(s.reg.sent).toEqual([{ id: MID, text: '[claude-manager] Task T-1 from the owner (priority high): Fix the login\nSteps\nhere\nPut "task: T-1" in the brief of the worker you give it to.' }]);
    expect(titleText(s.reg.sent[0]!.text)).toBe("Task");
  });

  test("a budget-paused manager gets it as a note instead of a woken turn", async () => {
    const s = setup(true);
    s.call("tasks.create", { cwd: "/tmp/proj", managerId: MID, title: "later", by });
    await flush();
    expect(s.reg.sent).toEqual([]);
    expect(s.reg.notes.map((n) => n.text)).toEqual(['[claude-manager] Task T-1 from the owner (priority normal): later\nPut "task: T-1" in the brief of the worker you give it to.']);
  });

  test("400 on bad args and over the limits, 404 on an unknown manager or parent", () => {
    const s = setup();
    const base = { cwd: "/tmp/proj", managerId: MID, title: "ok", by };
    expect(status(() => s.call("tasks.create", { ...base, managerId: "" }))).toBe(404);
    expect(status(() => s.call("tasks.create", { ...base, title: "x".repeat(201) }))).toBe(400);
    expect(status(() => s.call("tasks.create", { ...base, title: "x".repeat(200) }))).toBe(200);
    expect(status(() => s.call("tasks.create", { ...base, title: "\x01\x02" }))).toBe(400);
    expect(status(() => s.call("tasks.create", { ...base, body: "b".repeat(4001) }))).toBe(400);
    expect(status(() => s.call("tasks.create", { ...base, priority: 4 as 0 }))).toBe(400);
    expect(status(() => s.call("tasks.create", { ...base, by: "manager:x" }))).toBe(400);
    expect(status(() => s.call("tasks.create", { ...base, cwd: "rel" }))).toBe(400);
    expect(status(() => s.call("tasks.create", { ...base, managerId: "nobody" }))).toBe(404);
    expect(status(() => s.call("tasks.create", { ...base, parentId: 99 }))).toBe(404);
  });
});

describe("tasks.create without a manager", () => {
  test("the task stays unassigned in todo and nobody is told", async () => {
    const s = setup();
    const { task } = s.call("tasks.create", { cwd: "/tmp/proj", title: "someday", by });
    expect(task).toMatchObject({ status: "todo", managerId: null });
    await flush();
    expect([...s.reg.sent, ...s.reg.notes]).toEqual([]);
  });
});

describe("tasks.db that cannot be opened", () => {
  test("the host still starts: one log line, one owner notice, every verb is 503 tasks unavailable", async () => {
    const d = mkdtempSync(join(tmpdir(), "tasks-host-"));
    dirs.push(d);
    const raw = new Database(join(d, "tasks.db"));
    raw.run("PRAGMA user_version = 99");
    raw.close();
    const logs: string[] = [];
    const notices: string[] = [];
    const t = startTasks({ reg: fakeReg([]), log: (l) => logs.push(l), notify: (n) => notices.push(n), budgetPaused: () => false, dbPath: join(d, "tasks.db") });
    expect(t.db).toBeNull();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("tasks: the task system is off, the host runs without it (tasks unavailable: tasks.db schema v99");
    expect(notices).toHaveLength(1);
    for (const v of ["tasks.list", "tasks.get", "tasks.create", "tasks.priority", "tasks.comment", "tasks.analytics", "tasks.digest", "tasks.finish"] as const) {
      let err: unknown;
      try {
        (t.handlers[v] as (a: unknown, c: unknown) => unknown)({}, {});
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(CliError);
      expect((err as CliError).exitCode).toBe(503);
      expect((err as CliError).message).toStartWith("tasks unavailable: ");
    }
    await t.tick();
    expect([t.finish.closed(), t.finish.asks()]).toEqual([[], { items: [], complete: false }]); // never read as "all clear"
    t.dispose();
  });
});

describe("tasks.priority and tasks.comment", () => {
  test("priority writes a field row and a note only when it changes; a comment writes history and a note", async () => {
    const s = setup();
    s.call("tasks.create", { cwd: "/tmp/proj", managerId: MID, title: "Fix the login", by });
    expect(s.call("tasks.priority", { id: 1, priority: 0, by }).task.priority).toBe(0);
    s.call("tasks.priority", { id: 1, priority: 0, by });
    const h = s.call("tasks.comment", { id: 1, text: "  use the new API  ", by }).history;
    expect(h).toMatchObject({ kind: "comment", new: "use the new API", by });
    await flush();
    expect(s.reg.notes.map((n) => n.text)).toEqual([
      '[claude-manager] Owner set task T-1 "Fix the login" to priority urgent.',
      '[claude-manager] Owner comment on task T-1 "Fix the login": use the new API',
    ]);
    expect(s.reg.notes.map((n) => titleText(n.text))).toEqual(["Task", "Task"]);
    expect(status(() => s.call("tasks.comment", { id: 1, text: "c".repeat(2001), by }))).toBe(400);
    expect(status(() => s.call("tasks.comment", { id: 7, text: "hi", by }))).toBe(404);
    expect(status(() => s.call("tasks.priority", { id: 1, priority: -1 as 0, by }))).toBe(400);
  });
});

describe("read verbs", () => {
  test("list validates its args, get returns the detail, digest caps open tasks at 50", () => {
    const s = setup();
    for (let i = 0; i < 55; i++) upsertTask(s.db, { project: "p", cwd: "/p", title: `t${i}`, source: "owner" }, by, i + 1);
    upsertTask(s.db, { project: "p", cwd: "/p", title: "gone", source: "owner", status: "cancelled" }, by, 100);
    expect(status(() => s.call("tasks.list", { cursor: "nope" }))).toBe(400);
    expect(status(() => s.call("tasks.list", { status: ["open" as "todo"] }))).toBe(400);
    expect(status(() => s.call("tasks.list", { limit: 1.5 }))).toBe(400);
    const page = s.call("tasks.list", { limit: 10 });
    expect(page.items).toHaveLength(10);
    expect(s.call("tasks.list", { limit: 10, cursor: page.next! }).items[0]!.title).toBe("t45");
    expect(s.call("tasks.get", { id: 3 })).toMatchObject({ task: { title: "t2" }, subtasks: [], runs: [], evidence: [], historyNext: null });
    expect(status(() => s.call("tasks.get", { id: 999 }))).toBe(404);
    const dg = s.call("tasks.digest", {});
    expect(dg.open).toHaveLength(50);
    expect(dg.counts).toMatchObject({ todo: 55, cancelled: 1 });
    expect(Object.keys(dg.open[0]!).sort()).toEqual(["assigneeName", "id", "managerId", "priority", "project", "status", "title", "updatedAt", "why"]);
    expect(status(() => s.call("tasks.analytics", { since: Number.NaN }))).toBe(400);
    expect(s.call("tasks.analytics", { since: 0 }).tasks.length).toBe(56);
  });

  test("every tasks verb is a host verb; only the reads are shutdown-safe", () => {
    const verbs = ["tasks.list", "tasks.get", "tasks.create", "tasks.priority", "tasks.status", "tasks.comment", "tasks.analytics", "tasks.digest"] as const;
    for (const v of verbs) expect(HOST_VERBS).toContain(v);
    expect(verbs.filter((v) => SHUTDOWN_SAFE_VERBS.has(v))).toEqual(["tasks.list", "tasks.get", "tasks.analytics", "tasks.digest"]);
  });
});

describe("an owner move to Review", () => {
  test("stays in Review across the ticker's review check when the task has no runs", async () => {
    const d = mkdtempSync(join(tmpdir(), "tasks-host-"));
    dirs.push(d);
    let clock = 1000;
    const t = startTasks({ reg: fakeReg([]), log: () => undefined, budgetPaused: () => false, dbPath: join(d, "tasks.db"), now: () => clock, everyMs: 3_600_000 });
    t.dispose();
    const call = <V extends keyof TasksVerbs>(v: V, a: TasksVerbs[V]["args"]) => (t.handlers[v] as (x: unknown, c: unknown) => TasksVerbs[V]["result"])(a, {});
    const { task } = call("tasks.create", { cwd: "/tmp/proj", title: "Review the auth PR", by: "owner:loopback" });
    call("tasks.status", { id: task.id, status: "review", from: "todo", by: "owner:loopback" });
    clock += REVIEW_CHECK_MS + 1; // past the review check's throttle, so the tick really checks it
    await t.tick();
    expect(getTask(t.db!, task.id)!.status).toBe("review");
  });
});

describe("API → host, no mocks on either side", () => {
  test("the owner's create, priority and comment through /api/tasks reach the real verbs and the manager", async () => {
    const s = setup();
    // The host socket's error mapping (host.socket.ts) without the socket: CliError → HostCallError with its status.
    const mod = makeTasksModule(async ({ verb, args }) => {
      try {
        return await (s.handlers[verb as keyof typeof s.handlers] as (a: unknown, c: unknown) => unknown)(args, {});
      } catch (err) {
        if (err instanceof CliError) throw new HostCallError(err.message, err.exitCode === 503 ? 503 : REASON_STATUS[err.reason]);
        throw err;
      }
    });
    const BASE = "http://127.0.0.1:5759";
    const TOKEN = "t".repeat(64); // test-only
    const post = (path: string, body: unknown) => mod.write(new Request(`${BASE}${path}`, { method: "POST", body: JSON.stringify(body),
      headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" } }), undefined as never, path, { readOnly: false, token: TOKEN }, 5759);
    const made = await post("/api/tasks", { cwd: "/tmp/proj", managerId: MID, title: "Fix the login" });
    expect([made.status, (await made.json()).task.title]).toEqual([200, "Fix the login"]);
    expect((await post("/api/tasks/1/priority", { priority: 0 })).status).toBe(200);
    expect((await post("/api/tasks/1/comments", { text: "use the new API" })).status).toBe(200);
    expect((await post("/api/tasks/7/comments", { text: "x" })).status).toBe(404);
    await flush();
    expect(s.reg.sent).toHaveLength(1);
    expect(s.reg.notes).toHaveLength(2);
    expect(listHistory(s.db, 1).items.map((h) => [h.kind, h.by])).toEqual([["comment", "owner:loopback"], ["field", "owner:loopback"], ["created", "owner:loopback"]]);

    // The owner's board move: recorded as the owner, the manager gets a note, Done stamps done_at; a same-status move writes nothing.
    const moved = await post("/api/tasks/1/status", { status: "done", from: "todo" });
    expect([moved.status, (await moved.json()).task.status]).toEqual([200, "done"]);
    const doneAt = getTask(s.db, 1)!.doneAt;
    expect(doneAt).not.toBeNull();
    expect((await post("/api/tasks/1/status", { status: "done", from: "done" })).status).toBe(200);
    // A stale board (it still shows To do) must not reopen the Done task: 409, status and done_at kept.
    const stale = await post("/api/tasks/1/status", { status: "in_progress", from: "todo" });
    expect([stale.status, (await stale.json()).error]).toEqual([409, "task T-1 is done now, not todo; reload and try again"]);
    expect([getTask(s.db, 1)!.status, getTask(s.db, 1)!.doneAt]).toEqual(["done", doneAt]);
    expect((await post("/api/tasks/1/status", { status: "todo" })).status).toBe(400); // no from
    expect((await post("/api/tasks/1/status", { status: "bogus", from: "done" })).status).toBe(400);
    expect((await post("/api/tasks/9/status", { status: "todo", from: "todo" })).status).toBe(404);
    await flush();
    expect(s.reg.notes).toHaveLength(3);
    expect(s.reg.notes.at(-1)!.text).toContain("Owner moved task T-1 \"Fix the login\" from todo to done");
    const h = listHistory(s.db, 1).items[0]!;
    expect([h.kind, h.old, h.new, h.by]).toEqual(["status", "todo", "done", "owner:loopback"]);
    // Without the dashboard key (an agent's curl) the move is refused before the host.
    const agent = await mod.write(new Request(`${BASE}/api/tasks/1/status`, { method: "POST", body: JSON.stringify({ status: "cancelled", from: "done" }),
      headers: { origin: BASE, "content-type": "application/json" } }), undefined as never, "/api/tasks/1/status", { readOnly: false, token: TOKEN }, 5759);
    expect(agent.status).toBe(403);
    expect(getTask(s.db, 1)!.status).toBe("done");
  });
});

describe("what the host hears of tasks", () => {
  function heard(o: { fail?: boolean } = {}) {
    const d = mkdtempSync(join(tmpdir(), "tasks-host-"));
    dirs.push(d);
    const texts: unknown[] = [];
    const changes: string[][] = [];
    const logs: string[] = [];
    const fail = () => { if (o.fail) throw new Error("listener broke"); };
    const t = startTasks({ reg: fakeReg([{ id: MID, cwd: "/tmp/proj", projectKey: "-tmp-proj", brainKey: "-tmp-proj", transcriptPath: null }]), log: (l) => logs.push(l), budgetPaused: () => false,
      dbPath: join(d, "tasks.db"), now: () => 1000, everyMs: 3_600_000, onOwnerText: (a) => { texts.push(a); fail(); }, onChanged: (ids) => { changes.push(ids); fail(); } });
    t.dispose();
    const call = <V extends keyof TasksVerbs>(v: V, a: TasksVerbs[V]["args"]) => (t.handlers[v] as (x: unknown, c: unknown) => TasksVerbs[V]["result"])(a, {});
    return { ...t, call, texts, changes, logs };
  }

  test("every own message is passed on, also those the inbox skips; a backfilled one is not", () => {
    const h = heard();
    const say = (uuid: string, text: string, channel: "web" | "telegram" | "backfill", question?: boolean) => h.call("tasks.capture", { managerId: MID, uuid, text, channel, ...(question ? { question } : {}) }).captured;
    expect([say("u1", "ya", "web"), say("u2", "?why is it red", "telegram", true), say("u3", "please tidy the page", "web"), say("u4", "an old message here", "backfill")]).toEqual([false, false, true, true]);
    expect(h.texts).toEqual([
      { managerId: MID, uuid: "u1", text: "ya", channel: "web" },
      { managerId: MID, uuid: "u2", text: "?why is it red", channel: "telegram" },
      { managerId: MID, uuid: "u3", text: "please tidy the page", channel: "web" },
    ]);
    expect(status(() => h.call("tasks.capture", { managerId: "nobody", uuid: "u5", text: "ya", channel: "web" }))).toBe(404);
    expect(h.texts).toHaveLength(3);
    expect(h.changes).toEqual([[MID]]); // the one that is a request: the chat shows it as noted at once
  });

  test("a write or a tick that changed a task tells its chats once; a read, a quiet tick or a refused write says nothing", async () => {
    const h = heard();
    h.call("tasks.list", {});
    await h.tick();
    expect(h.changes).toEqual([]);
    h.call("tasks.create", { cwd: "/tmp/proj", managerId: MID, title: "one", by });
    h.call("tasks.create", { cwd: "/tmp/proj", title: "nobody's", by });
    expect(status(() => h.call("tasks.comment", { id: 99, text: "hi", by }))).toBe(404);
    expect(h.changes).toEqual([[MID], []]);
    upsertTask(h.db!, { project: "p", cwd: "/p", title: "found by the ticker", source: "manager", managerId: MID }, "host", 5);
    await h.tick();
    await h.tick();
    expect(h.changes).toEqual([[MID], [], [MID]]);
  });

  test("a listener that breaks fails neither the message nor the write", () => {
    const h = heard({ fail: true });
    expect(h.call("tasks.capture", { managerId: MID, uuid: "u1", text: "please tidy the page", channel: "web" }).captured).toBe(true);
    expect(h.call("tasks.create", { cwd: "/tmp/proj", managerId: MID, title: "one", by }).task.id).toBe(1);
    expect(h.logs).toHaveLength(3);
    expect(h.logs[0]).toContain("u1");
  });
});

describe("waits-for relations from the manager's tasks", () => {
  test("addBlockedBy and addBlocks are recorded once; self-links and unknown numbers are not", async () => {
    const d = mkdtempSync(join(tmpdir(), "tasks-host-"));
    dirs.push(d);
    const path = join(d, "transcript.jsonl");
    const make = (n: number) => `${callLine(`c${n}`, "TaskCreate", { subject: `part number ${n}` })}\n${resultLine(`c${n}`, `Task #${n} created successfully: part number ${n}`)}\n`;
    writeFileSync(path, make(1) + make(2) + make(3)
      + `${callLine("u1", "TaskUpdate", { taskId: "2", addBlockedBy: ["1", "2", "9"], addBlocks: ["3"] })}\n`
      + `${callLine("u2", "TaskUpdate", { taskId: "3", addBlockedBy: ["2"] })}\n`);
    const logs: string[] = [];
    const t = startTasks({ reg: fakeReg([{ id: MID, cwd: "/tmp/proj", projectKey: "-tmp-proj", brainKey: "-tmp-proj", transcriptPath: path }]), log: (l) => logs.push(l), budgetPaused: () => false, dbPath: join(d, "tasks.db"), everyMs: 3_600_000 });
    t.dispose();
    await t.tick();
    expect(t.db!.query("SELECT task_id, waits_for FROM task_links ORDER BY task_id").all()).toEqual([{ task_id: 2, waits_for: 1 }, { task_id: 3, waits_for: 2 }]);
    expect(logs.join("\n")).toContain("updated 1 task number(s) the mirror does not know");
  });
});

describe("tasks.list and tasks.get say whose check a request is", () => {
  const HOUR = 3_600_000;
  const NOW = 100 * 24 * HOUR;
  const GONE = "bbbbbbbb-0000-4000-8000-000000000002"; // test-only
  function wired(yourCheck?: (t: Task) => boolean) {
    const d = mkdtempSync(join(tmpdir(), "tasks-host-"));
    dirs.push(d);
    const reg = fakeReg([]);
    let board: ReturnType<typeof startBoard> | undefined;
    const t = startTasks({ reg, log: () => undefined, budgetPaused: () => false, dbPath: join(d, "tasks.db"), now: () => NOW, everyMs: 3_600_000, yourCheck: yourCheck ?? ((x) => board!.yourCheck(x)) });
    t.dispose();
    const chats: BoardReg = {
      list: () => [{ id: MID, cwd: "/p", brainKey: "bk", projectKey: "p", status: "working" } as ManagerRecord],
      workerList: () => [], approvalsOf: () => [], workNow: () => ({ working: false, last: "", shells: [] }),
    };
    board = startBoard({ reg: chats, db: t.db, log: () => undefined, now: () => NOW });
    const call = <V extends keyof TasksVerbs>(v: V, a: TasksVerbs[V]["args"]) => (t.handlers[v] as (x: unknown, c: unknown) => TasksVerbs[V]["result"])(a, {});
    const add = (title: string, at: number, over: Partial<Parameters<typeof upsertTask>[1]> = {}) =>
      upsertTask(t.db!, { project: "p", cwd: "/p", managerId: MID, title, source: "owner", status: "review", ...over }, by, at).task;
    return { call, add };
  }

  test("cases 9 and 10: the flag is on owner requests in review only, the same in the list and the detail", () => {
    const s = wired();
    const fresh = s.add("fresh request", NOW - HOUR);
    const old = s.add("old request", NOW - 25 * HOUR);
    const gone = s.add("request without chat", NOW - 60_000, { managerId: GONE });
    const work = s.add("manager work", NOW - 25 * HOUR, { source: "manager" });
    const open = s.add("open request", NOW - 25 * HOUR, { status: "todo" });
    const items = new Map(s.call("tasks.list", {}).items.map((i) => [i.id, i]));
    const detail = (id: number) => s.call("tasks.get", { id });
    expect([fresh, old, gone].map((t) => items.get(t.id)!.yourCheck)).toEqual([false, true, true]);
    expect([fresh, old, gone].map((t) => detail(t.id).yourCheck)).toEqual([false, true, true]);
    for (const t of [work, open]) {
      expect(items.get(t.id)).not.toHaveProperty("yourCheck");
      expect(detail(t.id)).not.toHaveProperty("yourCheck");
    }
  });

  test("a task waits for his answer only in review with an open question; otherwise the key is absent", () => {
    const s = setup();
    const add = (title: string) => s.call("tasks.create", { cwd: "/tmp/proj", managerId: MID, title, by }).task.id;
    const [asked, quiet, open] = [add("asked"), add("quiet"), add("open")] as const;
    s.db.run("UPDATE tasks SET status = 'review' WHERE id IN (?, ?)", [asked, quiet]);
    for (const id of [asked, open]) s.db.run("INSERT INTO owner_questions (manager_id, project, task_id, text, asked_at) VALUES (?, '-tmp-proj', ?, 'Which one?', 1)", [MID, id]);
    const items = new Map(s.call("tasks.list", {}).items.map((i) => [i.id, i]));
    expect(items.get(asked)!.waitsOnYou).toBe(true);
    expect(s.call("tasks.get", { id: asked }).waitsOnYou).toBe(true);
    for (const id of [quiet, open]) {
      expect(items.get(id)).not.toHaveProperty("waitsOnYou");
      expect(s.call("tasks.get", { id })).not.toHaveProperty("waitsOnYou");
    }
  });

  test("case 15: a page of 100 normal tasks asks nobody whose check they are", () => {
    let calls = 0;
    const s = wired(() => (calls++, true));
    for (let i = 0; i < 100; i++) s.add(`normal task ${i}`, NOW - i, { source: "manager" });
    expect(s.call("tasks.list", { limit: 100 }).items).toHaveLength(100);
    expect(calls).toBe(0);
  });
});

describe("the open-tasks snapshot between ticks", () => {
  /** A module with its timers running (no tick), writing under its own home; `run` restores the home afterwards. */
  async function live(run: (s: ReturnType<typeof setup> & { logs: string[]; home: string }) => unknown, breakFolder = false) {
    const home = mkdtempSync(join(tmpdir(), "tasks-fresh-"));
    dirs.push(home);
    if (breakFolder) writeFileSync(join(home, "tasks"), "a file, not a folder");
    const before = process.env.CLAUDE_MANAGER_HOME;
    process.env.CLAUDE_MANAGER_HOME = home;
    const logs: string[] = [];
    const reg = fakeReg([{ id: MID, cwd: "/tmp/proj", projectKey: "-tmp-proj", brainKey: "-tmp-proj", transcriptPath: null }]);
    const t = startTasks({ reg, log: (l) => logs.push(l), budgetPaused: () => false, dbPath: join(home, "tasks.db"), everyMs: 3_600_000 });
    const call = <V extends keyof TasksVerbs>(v: V, a: TasksVerbs[V]["args"]) => (t.handlers[v] as (x: unknown, c: unknown) => TasksVerbs[V]["result"])(a, {});
    try {
      await run({ ...t, db: t.db!, reg, call, logs, home });
    } finally {
      t.dispose();
      process.env.CLAUDE_MANAGER_HOME = before;
    }
  }
  /** Longer than the module's 1 s check. */
  const pastCheck = () => Bun.sleep(1_200);
  const open = () => readOpenSnapshot()?.managers[MID] ?? [];
  const create = { cwd: "/tmp/proj", managerId: MID, title: "Fix the login page", by };

  test("a closed task is gone as soon as the call returns", () => live((s) => {
    const { task } = s.call("tasks.create", create);
    expect(open().map((t) => t.id)).toEqual([task.id]);
    s.call("tasks.close", { managerId: MID, ids: [task.id], as: "done", reason: "merged", evidence: "abc1234", result: "The login works." });
    expect(open()).toEqual([]);
  }));

  test("a question written outside the tasks verbs shows within about a second, without a tick", () => live(async (s) => {
    const { task } = s.call("tasks.create", create);
    expect(open()[0]!.turn).toBe("manager");
    s.db.run("INSERT INTO owner_questions (manager_id, project, task_id, text, asked_at) VALUES (?, '-tmp-proj', ?, 'Which one?', 1)", [MID, task.id]);
    await pastCheck();
    expect(open()[0]!.turn).toBe("owner");
  }));

  test("with nothing written the file is left alone", () => live(async (s) => {
    s.call("tasks.create", create);
    rmSync(openSnapshotPath()); // a rewrite would bring it back
    s.call("tasks.list", {});
    await pastCheck();
    expect(existsSync(openSnapshotPath())).toBe(false);
  }));

  test("a snapshot that cannot be written fails no verb and is logged once", () => live(async (s) => {
    expect(s.call("tasks.create", create).task.id).toBe(1);
    expect(s.call("tasks.create", { ...create, title: "Second" }).task.id).toBe(2);
    await pastCheck();
    expect(s.logs.filter((l) => l.includes("open tasks snapshot"))).toHaveLength(1);
  }, true));

  test("after dispose nothing writes it", () => live(async (s) => {
    s.dispose();
    upsertTask(s.db, { project: "-tmp-proj", cwd: "/tmp/proj", managerId: MID, title: "late", source: "manager" }, "host", 1);
    await pastCheck();
    expect(existsSync(openSnapshotPath())).toBe(false);
  }));
});

describe("steps left open under closed tasks", () => {
  test("the first tick closes an old step in review once, the next one says nothing", async () => {
    const d = mkdtempSync(join(tmpdir(), "tasks-host-"));
    dirs.push(d);
    const logs: string[] = [];
    const t = startTasks({ reg: fakeReg([]), log: (l) => logs.push(l), budgetPaused: () => false, dbPath: join(d, "tasks.db"), everyMs: 3_600_000 });
    t.dispose();
    const add = (status: "review", parentId: number | null) => upsertTask(t.db!, { project: "p", cwd: "/p", title: "old", source: "owner", status, parentId }, "host", 1).task.id;
    const request = add("review", null);
    const step = add("review", request);
    t.db!.run("UPDATE tasks SET status = 'done', result = 'finished' WHERE id = ?", [request]);
    t.db!.run("INSERT INTO task_history (task_id, at, by, kind, field, old, new) VALUES (?, 2, 'host', 'status', 'status', 'review', 'done')", [request]);
    await t.tick();
    expect(getTask(t.db!, step)!.status).toBe("done");
    const said = () => logs.filter((l) => l.includes("left open under closed tasks"));
    expect(said()).toEqual(["tasks: closed 1 steps left open under closed tasks: T-2"]);
    const rows = listHistory(t.db!, step).items.length;
    await t.tick();
    expect(listHistory(t.db!, step).items).toHaveLength(rows);
    expect(said()).toHaveLength(1);
  });
});

describe("tasks.hanging", () => {
  test("gives the first rows without documents, how many are left, and counts of all", () => {
    const s = setup();
    for (let i = 0; i < 60; i++) upsertTask(s.db, { project: "-tmp-proj", cwd: "/tmp/proj", managerId: MID, title: `task ${i}`, source: "manager", status: "todo" }, "host", i);
    upsertTask(s.db, { project: "-tmp-proj", cwd: "/tmp/proj", managerId: MID, title: "a plan", source: "manager", kind: "plan", status: "todo" }, "host", 1);
    const r = s.call("tasks.hanging", { managerId: MID });
    expect([r.rows.length, r.more, r.counts.open, r.counts.manager, r.counts.material]).toEqual([50, 10, 60, 60, 1]);
    expect(s.call("tasks.hanging", { project: "-tmp-proj", limit: 200 }).rows).toHaveLength(60);
    expect(s.call("tasks.hanging", { project: "-TMP-proj", limit: 200 }).rows).toEqual([]); // may be another folder
    expect(s.call("tasks.hanging", { managerId: "nobody" }).rows).toEqual([]);
    for (const limit of [0, 201, 1.5, "5" as unknown as number]) expect(() => s.call("tasks.hanging", { limit })).toThrow(CliError);
    expect(HOST_VERBS).toContain("tasks.hanging");
  });
});

describe("a garbage tasks.db", () => {
  test("is closed again after it fails to open, and the verbs say why", () => {
    const d = mkdtempSync(join(tmpdir(), "tasks-host-"));
    dirs.push(d);
    writeFileSync(join(d, "tasks.db"), "this is not a sqlite database at all, just text".repeat(100));
    const close = spyOn(Database.prototype, "close");
    try {
      const logs: string[] = [];
      const t = startTasks({ reg: fakeReg([]), log: (l) => logs.push(l), budgetPaused: () => false, dbPath: join(d, "tasks.db") });
      expect(t.db).toBeNull();
      expect(close).toHaveBeenCalledTimes(1);
      expect(logs[0]).toContain(`open tasks.db ${join(d, "tasks.db")}:`);
    } finally {
      close.mockRestore();
    }
  });
});
