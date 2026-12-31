import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brainFile } from "../src/brain/brain.paths.ts";
import { readBrain, readHistory } from "../src/brain/brain.store.ts";
import { brainHandlers } from "../src/host/host.brain.verbs.ts";
import type { HandlerContext } from "../src/host/host.socket.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import { startTasks } from "../src/tasks/tasks.host.ts";
import { taskAnalytics } from "../src/tasks/tasks.analytics.ts";
import { gitCheck } from "../src/tasks/tasks.git.ts";
import { REVIEW_CHECK_MS, REVIEW_STUCK_MS, syncReview, type SyncCtx } from "../src/tasks/tasks.sync.ts";
import { STUCK_WHY } from "../src/tasks/tasks.types.ts";
import { applyStep, getTask, listHistory, listTasks, runsOf, updateFields, upsertRun, upsertTask } from "../src/tasks/tasks.store.ts";
import { openTasksDb, TASKS_SCHEMA_VERSION } from "../src/tasks/tasks.db.ts";
import type { Database } from "bun:sqlite";
import { writeRecord } from "../src/verify/verify.store.ts";
import type { ReportRecord } from "../src/verify/verify.types.ts";
import { callLine, fakeReg, MID, record, resultLine, tempRepo, usageLine, worker } from "./tasks.fixture.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "tasks-sync-"));
  dirs.push(d);
  return d;
};

/** A ticker over a fake registry with one manager in a temp repo. */
function setup(o: { dbPath?: string; transcript?: string; now?: () => number } = {}) {
  const repo = tempRepo(dirs);
  const reg = fakeReg([{ id: MID, cwd: repo.dir, projectKey: "-tmp-proj", brainKey: "-tmp-proj", transcriptPath: o.transcript ?? null }]);
  const logs: string[] = [];
  const t = startTasks({ reg, log: (l) => logs.push(l), budgetPaused: () => false, dbPath: o.dbPath ?? join(tmp(), "tasks.db"), everyMs: 3_600_000, ...(o.now ? { now: o.now } : {}) });
  return { ...t, db: t.db!, reg, repo, logs };
}
const only = (db: Parameters<typeof listTasks>[0]) => {
  const items = listTasks(db, {}).items;
  expect(items).toHaveLength(1);
  return items[0]!;
};

describe("worker runs", () => {
  test("launch → in_progress (auto task), report → review, merged commit → done with tokens and branch", async () => {
    const s = setup();
    const w = worker({ taskId: "w1", transcriptPath: join(tmp(), "w1.jsonl"), name: "wkr-coder-01" });
    writeFileSync(w.transcriptPath!, `${usageLine("r1", 100)}\n${usageLine("r1", 120)}\n${usageLine("r2", 30)}\n`);
    s.reg.workers.set(MID, [w]);
    await s.tick();
    const t = only(s.db);
    expect(t).toMatchObject({ source: "auto", status: "in_progress", title: "build the parser", assigneeName: "wkr-coder-01", assigneeRole: "coder" });
    expect(runsOf(s.db, t.id)[0]).toMatchObject({ runKey: "tu-w1", link: "auto", endedAt: null });

    const sha = s.repo.commit("parser.ts");
    writeRecord(record(w, { commits: [sha], files: [join(s.repo.dir, "parser.ts")], cwd: s.repo.dir }));
    s.reg.workers.set(MID, [{ ...w, status: "completed", endedAt: new Date().toISOString() }]);
    await s.tick();
    expect(getTask(s.db, t.id)).toMatchObject({ status: "done", unverified: false, branch: "main" });
    expect(runsOf(s.db, t.id)[0]).toMatchObject({ outcome: "verified", tokens: 150, model: "claude-sonnet" });
    expect(listHistory(s.db, t.id).items.filter((h) => h.kind === "status").map((h) => h.new)).toEqual(["done", "review"]);
    s.dispose();
  });

  test("an unmerged commit stays in review", async () => {
    const s = setup();
    const w = worker({ taskId: "w2" });
    s.reg.workers.set(MID, [w]);
    await s.tick();
    s.repo.git("checkout", "-q", "-b", "side");
    const sha = s.repo.commit("side.ts");
    writeRecord(record(w, { commits: [sha], files: ["side.ts"] }));
    s.reg.workers.set(MID, [{ ...w, status: "completed" }]);
    await s.tick();
    expect(only(s.db).status).toBe("review");
    s.dispose();
  });

  test("failed → blocked; escalated → blocked with the watchdog line; stopped by the owner → todo", async () => {
    const s = setup();
    const a = worker({ taskId: "a", description: "alpha job" });
    const b = worker({ taskId: "b", description: "bravo job" });
    const c = worker({ taskId: "c", description: "charlie job" });
    s.reg.workers.set(MID, [a, b, c]);
    await s.tick();
    s.reg.workers.set(MID, [{ ...a, status: "failed" }, { ...b, escalated: true, alert: "hang: no tool call for 12 min" }, { ...c, status: "stopped", by: "owner" }]);
    await s.tick();
    const by = (title: string) => listTasks(s.db, { q: title }).items[0]!;
    expect(by("alpha")).toMatchObject({ status: "blocked", why: "worker failed" });
    expect(by("bravo")).toMatchObject({ status: "blocked", why: "hang: no tool call for 12 min" });
    expect(by("charlie")).toMatchObject({ status: "todo", why: "stopped by owner" });
    expect(runsOf(s.db, by("alpha").id)[0]!.outcome).toBe("failed");
    expect(runsOf(s.db, by("bravo").id)[0]!.endedAt).toBeNull();
    s.dispose();
  });

  test("`task: T-n` in the brief links to that task; nested workers are not tasks", async () => {
    const s = setup();
    const { task } = upsertTask(s.db, { project: "-tmp-proj", cwd: s.repo.dir, title: "owner job", source: "owner", managerId: MID }, "owner:loopback", 1);
    s.reg.briefs.set("w3", "Task: T-1\ntask: T-1 do the owner job");
    s.reg.workers.set(MID, [worker({ taskId: "w3", description: "something else" }), worker({ taskId: "n1", parentToolUseId: "tu-w3" })]);
    await s.tick();
    expect(only(s.db)).toMatchObject({ id: task.id, status: "in_progress" });
    expect(runsOf(s.db, task.id).map((r) => [r.runKey, r.link])).toEqual([["tu-w3", "explicit"]]);
    s.dispose();
  });

  test("a helper leaves the planned minutes of a request alone and gives its step an estimate", async () => {
    const s = setup();
    const add = (title: string, o: { estMin?: number; parentId?: number } = {}) =>
      upsertTask(s.db, { project: "-tmp-proj", cwd: s.repo.dir, title, source: "owner", managerId: MID, ...o }, "owner:loopback", 1).task.id;
    const ids = [add("alpha", { estMin: 200 }), add("bravo")];
    ids.push(add("charlie", { parentId: ids[0]! }));
    for (const id of ids) s.reg.briefs.set(`w${id}`, `Task: T-${id}\nGoal: draw`);
    s.reg.workers.set(MID, ids.map((id) => worker({ taskId: `w${id}`, description: "something else" })));
    await s.tick();
    expect(ids.map((id) => runsOf(s.db, id).length)).toEqual([1, 1, 1]);
    expect(ids.map((id) => getTask(s.db, id)!.estMin)).toEqual([200, null, expect.any(Number)]);
    s.dispose();
  });

  test("a host restart resumes: a lost run with a DONE record goes to review, without one to blocked", async () => {
    const dbPath = join(tmp(), "tasks.db");
    const s = setup({ dbPath });
    const a = worker({ taskId: "ra", description: "alpha job" });
    const b = worker({ taskId: "rb", description: "bravo job" });
    s.reg.workers.set(MID, [a, b]);
    await s.tick();
    s.dispose();
    s.db.close();
    writeRecord(record(a, { commits: [], files: [], need: "verify" }));
    const again = setup({ dbPath });
    await again.tick();
    expect(listTasks(again.db, { q: "alpha" }).items[0]).toMatchObject({ status: "review" });
    expect(listTasks(again.db, { q: "bravo" }).items[0]).toMatchObject({ status: "blocked", why: "worker lost (host restart)" });
    expect(runsOf(again.db, listTasks(again.db, { q: "alpha" }).items[0]!.id)[0]).toMatchObject({ resumedAt: null, outcome: "unverified" });
    again.dispose();
  });

  test("a tasks.db without task_runs.resumed_at keeps its rows and gets the column, also when opened twice", () => {
    const path = join(tmp(), "tasks.db");
    const old = openTasksDb(path);
    const { task } = upsertTask(old, { project: "-tmp-proj", cwd: "/tmp/proj", title: "kept", source: "owner" }, "host", 1);
    upsertRun(old, { managerId: MID, runKey: "r1", taskId: task.id, agentId: null, name: null, role: "coder", model: null, wstatus: "running", link: "explicit", rid: null, startedAt: 1 });
    old.run("ALTER TABLE task_runs DROP COLUMN resumed_at");
    old.close();
    openTasksDb(path).close();
    const db = openTasksDb(path);
    expect(runsOf(db, task.id)).toMatchObject([{ runKey: "r1", resumedAt: null }]);
    expect(db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(TASKS_SCHEMA_VERSION);
    db.close();
  });

  test("pending token sums run one per tick and survive a host restart", async () => {
    const dbPath = join(tmp(), "tasks.db");
    const s = setup({ dbPath });
    const ws = ["ta", "tb"].map((id) => worker({ taskId: id, description: `${id} job`, transcriptPath: join(tmp(), `${id}.jsonl`) }));
    ws.forEach((w, i) => writeFileSync(w.transcriptPath!, `${usageLine(`r${i}`, 10 * (i + 1))}\n`));
    s.reg.workers.set(MID, ws);
    await s.tick();
    s.reg.workers.set(MID, ws.map((w) => ({ ...w, status: "completed" as const })));
    await s.tick();
    const tokens = (db: Database) => db.query<{ tokens: number | null }, []>("SELECT tokens FROM task_runs ORDER BY run_key").all().map((r) => r.tokens);
    expect(tokens(s.db).filter((t) => t !== null)).toHaveLength(1);
    s.dispose();
    s.db.close();
    const again = setup({ dbPath });
    again.reg.workers.set(MID, ws.map((w) => ({ ...w, status: "completed" as const })));
    await again.tick();
    expect(tokens(again.db)).toEqual([10, 20]);
    again.dispose();
  });

  test("a removed manager stops its runs and blocks their tasks", async () => {
    const s = setup();
    s.reg.workers.set(MID, [worker({ taskId: "w4" })]);
    await s.tick();
    s.reg.managers = [];
    await s.tick();
    expect(only(s.db)).toMatchObject({ status: "blocked", why: "manager removed" });
    expect(runsOf(s.db, 1)[0]!.outcome).toBe("stopped");
    s.dispose();
  });
});

describe("a resumed helper (R9)", () => {
  /** T-1 worked on by one helper that ran to `end`; T-2 is TaskCreate #20 of this chat. `resume(message)` wakes the helper. */
  let helpers = 0;
  async function ended(end: Partial<WorkerView> = { status: "completed" }) {
    const s = setup();
    const helper = `h${++helpers}`; // verify records outlive a case: each has a helper of its own
    const said = new Map<string, string>();
    const control = s.reg.workerControl;
    s.reg.workerControl = (id) => {
      const c = control(id);
      return { ...c, workers: { ...c.workers, said: (taskId: string) => said.get(taskId) ?? null } };
    };
    const make = (title: string, extId?: string) => upsertTask(s.db, { project: "-tmp-proj", cwd: s.repo.dir, title, source: extId ? "manager" : "owner",
      managerId: MID, ...(extId ? { scope: `${MID}:0`, extId } : {}) }, "owner:loopback", 1).task.id;
    const first = make("alpha job");
    const second = make("bravo job", "20");
    const w = worker({ taskId: helper, description: "unrelated words" });
    s.reg.briefs.set(helper, `Task: T-${first}`);
    const show = async (o: Partial<WorkerView>) => {
      s.reg.workers.set(MID, [{ ...w, ...o }]);
      await s.tick();
    };
    await show({});
    await show(end);
    const resume = async (message?: string) => {
      if (message === undefined) said.delete(helper);
      else said.set(helper, message);
      await show({});
      await show({}); // a second tick opens no second run
    };
    const status = (id: number) => getTask(s.db, id)!.status;
    const keys = (id: number) => runsOf(s.db, id).map((r) => r.runKey);
    return { ...s, w, key: w.toolUseId!, first, second, show, resume, status, keys };
  }
  const done = (s: { db: Database }, id: number) => s.db.run("UPDATE tasks SET status = 'done', done_at = 5 WHERE id = ?", [id]);

  for (const [name, message] of [["T-n", (id: number) => `Task: T-${id} do it`], ["#n", () => "Task: #20"]] as const) {
    test(`resumed with Task: ${name} moves that task, with a run of its own; the done one stays`, async () => {
      const s = await ended();
      done(s, s.first);
      const before = runsOf(s.db, s.first);
      await s.resume(message(s.second));
      expect([s.status(s.first), s.status(s.second)]).toEqual(["done", "in_progress"]);
      expect(s.keys(s.second)).toEqual([`${s.key}@T-${s.second}`]);
      await s.show({ status: "completed" });
      expect([s.status(s.first), s.status(s.second)]).toEqual(["done", "review"]);
      expect(runsOf(s.db, s.first)).toEqual(before);
      expect(s.keys(s.second)).toHaveLength(1);
      s.dispose();
    });
  }

  test("no task named and the former one in review: it stays there while the run is live and after", async () => {
    const s = await ended();
    await s.resume("also check X");
    expect(s.status(s.first)).toBe("review");
    expect(runsOf(s.db, s.first)).toMatchObject([{ runKey: s.key, aside: true, endedAt: null }]);
    await s.show({ status: "failed" });
    expect(s.status(s.first)).toBe("review");
    expect(runsOf(s.db, s.first)).toMatchObject([{ aside: true, outcome: "failed" }]);
    s.dispose();
  });

  test("no message known (the host restarted) and the former one blocked: in progress again", async () => {
    const s = await ended({ status: "stopped", by: "host" });
    expect(s.status(s.first)).toBe("blocked");
    await s.resume();
    expect(s.status(s.first)).toBe("in_progress");
    expect(runsOf(s.db, s.first)).toMatchObject([{ runKey: s.key, aside: false }]);
    s.dispose();
  });

  test("no message known and the former one done: recorded aside, nothing reopens", async () => {
    const s = await ended();
    done(s, s.first);
    await s.resume();
    expect(s.status(s.first)).toBe("done");
    expect(runsOf(s.db, s.first)).toMatchObject([{ aside: true }]);
    s.dispose();
  });

  test("Task: names the done former task: opened and remembered, closed again when nothing changed", async () => {
    const s = await ended();
    done(s, s.first);
    await s.resume(`Task: T-${s.first}`);
    expect(s.status(s.first)).toBe("in_progress");
    expect(s.db.query("SELECT task_id AS id FROM task_reopened").all()).toEqual([{ id: s.first }]);
    writeRecord(record(s.w, { at: new Date(Date.now() + 1000).toISOString(), cwd: s.repo.dir }));
    await s.show({ status: "completed" });
    expect(s.status(s.first)).toBe("done");
    s.dispose();
  });

  test("a task that does not exist or is cancelled counts as not named", async () => {
    for (const cancelled of [false, true]) {
      const s = await ended();
      if (cancelled) s.db.run("UPDATE tasks SET status = 'cancelled' WHERE id = ?", [s.second]);
      await s.resume(`Task: T-${cancelled ? s.second : 999}`);
      expect(s.status(s.first)).toBe("review");
      expect(runsOf(s.db, s.first)).toMatchObject([{ aside: true }]);
      expect(runsOf(s.db, s.second)).toEqual([]);
      s.dispose();
    }
  });

  test("a task only mentioned in the message is not named: the former one moves", async () => {
    const s = await ended({ status: "stopped", by: "host" });
    done(s, s.second);
    const before = getTask(s.db, s.second)!;
    const history = listHistory(s.db, s.second).items;
    await s.resume(`Fix the test; see task: T-${s.second}`);
    expect(s.status(s.first)).toBe("in_progress");
    expect(getTask(s.db, s.second)).toEqual(before);
    expect(listHistory(s.db, s.second).items).toEqual(history);
    expect(runsOf(s.db, s.second)).toEqual([]);
    s.dispose();
  });

  test("resumed with another project's task number: that task is untouched, the former one moves", async () => {
    const s = await ended({ status: "stopped", by: "host" });
    s.db.run("UPDATE tasks SET project = '-tmp-other', status = 'done', done_at = 5 WHERE id = ?", [s.second]);
    const before = getTask(s.db, s.second)!;
    const history = listHistory(s.db, s.second).items;
    await s.resume(`Task: T-${s.second}`);
    expect(s.status(s.first)).toBe("in_progress");
    expect(getTask(s.db, s.second)).toEqual(before);
    expect(listHistory(s.db, s.second).items).toEqual(history);
    expect(runsOf(s.db, s.second)).toEqual([]);
    s.dispose();
  });

  test("resumed twice for the same other task: one run row", async () => {
    const s = await ended();
    for (let i = 0; i < 2; i++) {
      await s.resume(`Task: T-${s.second}`);
      await s.show({ status: "completed" });
    }
    expect(s.keys(s.second)).toEqual([`${s.key}@T-${s.second}`]);
    expect(s.keys(s.first)).toEqual([s.key]);
    s.dispose();
  });
});

describe("guards of the ticker", () => {
  // T-920: the manager clears the report with `verify ok` (manager-ok), merges with --no-ff after the worker ended and deletes the branch.
  test("merged after the worker ended, branch deleted, cleared by the manager → done at the next review check", async () => {
    let clock = Date.now();
    const s = setup({ now: () => clock });
    const w = worker({ taskId: "mg" });
    s.reg.workers.set(MID, [w]);
    await s.tick();
    s.repo.git("checkout", "-q", "-b", "worktree-agent-mg");
    const sha = s.repo.commit("feature.ts");
    const ok = { how: "manager-ok" as const, at: new Date(clock).toISOString(), ref: "diff read; tests pass" };
    writeRecord(record(w, { commits: [sha], files: ["feature.ts"], need: "verify", resolved: ok, cwd: s.repo.dir }));
    s.reg.workers.set(MID, [{ ...w, status: "completed" }]);
    await s.tick();
    expect(only(s.db)).toMatchObject({ status: "review", branch: "worktree-agent-mg" });
    s.repo.git("checkout", "-q", "main");
    s.repo.git("merge", "-q", "--no-ff", "-m", "Merge branch 'worktree-agent-mg'", "worktree-agent-mg");
    s.repo.git("branch", "-D", "worktree-agent-mg");
    clock += REVIEW_CHECK_MS;
    await s.tick();
    expect(only(s.db)).toMatchObject({ status: "done", unverified: false });
    s.dispose();
  });

  test("a failed run without a record does not hold a task whose later run is merged and verified", async () => {
    const s = setup();
    const a = worker({ taskId: "fa", description: "the flaky job" });
    s.reg.workers.set(MID, [a]);
    await s.tick();
    s.reg.workers.set(MID, [{ ...a, status: "failed" }]);
    await s.tick();
    const t = only(s.db);
    const b = worker({ taskId: "fb", description: "retry" });
    s.reg.briefs.set("fb", `task: T-${t.id}`);
    s.reg.workers.set(MID, [{ ...a, status: "failed" }, b]);
    await s.tick();
    writeRecord(record(b, { commits: [s.repo.commit("fix.ts")], files: ["fix.ts"], cwd: s.repo.dir }));
    s.reg.workers.set(MID, [{ ...a, status: "failed" }, { ...b, status: "completed" }]);
    await s.tick();
    expect(getTask(s.db, t.id)!.status).toBe("done");
    s.dispose();
  });

  test("finished but not merged past REVIEW_STUCK_MS: stays in Review and says why", async () => {
    let clock = Date.now();
    const s = setup({ now: () => clock });
    const w = worker({ taskId: "st" });
    s.reg.workers.set(MID, [w]);
    await s.tick();
    s.repo.git("checkout", "-q", "-b", "side");
    writeRecord(record(w, { commits: [s.repo.commit("side.ts")], files: ["side.ts"], cwd: s.repo.dir }));
    s.reg.workers.set(MID, [{ ...w, status: "completed" }]);
    await s.tick();
    expect(only(s.db)).toMatchObject({ status: "review", why: null });
    clock += REVIEW_STUCK_MS + REVIEW_CHECK_MS;
    await s.tick();
    expect(only(s.db)).toMatchObject({ status: "review", why: `${STUCK_WHY}: merge not detected` });
    s.dispose();
  });

  test("a reported run without a verify record stays in Review (done needs evidence)", async () => {
    const s = setup();
    const w = worker({ taskId: "ne" });
    s.reg.workers.set(MID, [w]);
    await s.tick();
    s.reg.workers.set(MID, [{ ...w, status: "completed" }]);
    await s.tick();
    expect(only(s.db).status).toBe("review");
    s.dispose();
  });

  test("re-entry: a tick asked for while one runs gets that same run, not a second one", async () => {
    const s = setup();
    let lists = 0;
    const list = s.reg.list;
    s.reg.list = () => (lists++, list());
    const [a, b] = [s.tick(), s.tick()];
    expect(a).toBe(b);
    await a;
    expect(lists).toBe(1);
    await s.tick();
    expect(lists).toBe(2);
    s.dispose();
  });

  test("a relaunch by the same role after a failure is a bounce: in analytics and in the task's count", async () => {
    const s = setup();
    const w = worker({ taskId: "b1", description: "the flaky job" });
    s.reg.workers.set(MID, [w]);
    await s.tick();
    s.reg.workers.set(MID, [{ ...w, status: "failed" }]);
    await s.tick();
    const t = only(s.db);
    expect(t.status).toBe("blocked");
    s.reg.briefs.set("b2", `task: T-${t.id}`);
    s.reg.workers.set(MID, [{ ...w, status: "failed" }, worker({ taskId: "b2", description: "retry" })]);
    await s.tick();
    expect(getTask(s.db, t.id)!.status).toBe("in_progress");
    const a = taskAnalytics(s.db, 0, Date.now());
    expect(a.tasks[0]).toMatchObject({ id: t.id, bounces: 1, runs: 2 });
    expect((s.handlers["tasks.get"] as (x: unknown, c: unknown) => { bounces: number })({ id: t.id }, {}).bounces).toBe(1);
    s.dispose();
  });

  test("a TaskCreate matching an auto task made this turn takes it over instead of adding a second row", async () => {
    const path = join(tmp(), "mgr.jsonl");
    writeFileSync(path, "");
    const s = setup({ transcript: path });
    s.reg.workers.set(MID, [worker({ taskId: "d1", description: "write the lexer for the parser" })]);
    await s.tick();
    expect(only(s.db)).toMatchObject({ source: "auto", extId: null });
    writeFileSync(path, `${callLine("c1", "TaskCreate", { subject: "Write the lexer" })}\n${resultLine("c1", "Task #1 created successfully: Write the lexer")}\n`);
    await s.tick();
    expect(only(s.db)).toMatchObject({ source: "auto", extId: "1", status: "in_progress" });
    s.dispose();
  });

  test("the review-check memory keeps only open Review tasks", async () => {
    const s = setup();
    const ctx: SyncCtx = { db: s.db, host: s.reg, git: gitCheck(() => undefined), log: () => undefined, now: Date.now, record: () => null, brainDone: () => undefined,
      since: 0, reviewChecked: new Map([[41, 1], [42, 1]]) };
    await syncReview(ctx);
    expect([...ctx.reviewChecked.keys()]).toEqual([]);
    s.dispose();
  });
});

describe("manager mirror", () => {
  test("TaskCreate makes a todo task, a launch naming #1 links to it, TaskUpdate completed without runs → done", async () => {
    const path = join(tmp(), "mgr.jsonl");
    writeFileSync(path, `${callLine("c1", "TaskCreate", { subject: "Write the lexer", description: "tokens" })}\n${resultLine("c1", "Task #1 created successfully: Write the lexer")}\n`);
    const s = setup({ transcript: path });
    await s.tick();
    expect(only(s.db)).toMatchObject({ source: "manager", extId: "1", status: "todo", title: "Write the lexer", scope: `${MID}:0` });
    writeFileSync(path, `${callLine("u1", "TaskUpdate", { taskId: "1", status: "completed" })}\n${callLine("u2", "TaskUpdate", { taskId: "9", status: "completed" })}\n`, { flag: "a" });
    await s.tick();
    expect(only(s.db).status).toBe("done");
    expect(s.logs).toContain(`tasks: manager ${MID} updated 1 task number(s) the mirror does not know; ignored`);
    s.dispose();
  });
});

describe("brain tasks", () => {
  const ctx = { conn: {}, push: () => undefined, onClose: () => undefined } as HandlerContext;
  const brain = brainHandlers({ now: Date.now, checkpoint: () => ({ queued: false }) });
  const touch = (key: string, at: number) => utimesSync(brainFile(key), at / 1000, at / 1000);

  test("an added item is a backlog task; marked done → done; removed → cancelled", async () => {
    const key = "-tmp-proj";
    const s = setup();
    const put = (texts: string[]) => {
      const cur = readBrain(key);
      const tasks = texts.map((text) => cur.sections.tasks.find((i) => i.text === text) ?? { text });
      return brain["brain.put"]!({ key, sections: { ...cur.sections, tasks }, etag: cur.etag, by: "manager:abc" }, ctx);
    };
    await put(["ship the release notes", "rotate the signing key"]);
    touch(key, 1_000_000);
    await s.tick();
    const rows = listTasks(s.db, {}).items;
    expect(rows.map((t) => [t.title, t.status, t.source]).sort()).toEqual([["rotate the signing key", "backlog", "brain"], ["ship the release notes", "backlog", "brain"]]);
    const notes = readBrain(key).sections.tasks.find((i) => i.text === "ship the release notes")!;
    await brain["brain.item"]!({ key, id: notes.id, action: "done", by: "manager:abc" }, ctx);
    await put([]);
    touch(key, 2_000_000);
    await s.tick();
    expect(listTasks(s.db, { q: "release" }).items[0]!.status).toBe("done");
    expect(listTasks(s.db, { q: "signing" }).items[0]!.status).toBe("cancelled");
    s.dispose();
  });

  test("a brain task done through worker events marks the brain item done as tasks, never as the owner", async () => {
    const key = "-tmp-proj";
    const s = setup();
    const cur = readBrain(key);
    await brain["brain.put"]!({ key, sections: { ...cur.sections, tasks: [{ text: "migrate the billing tables" }] }, etag: cur.etag, by: "manager:abc" }, ctx);
    await s.tick();
    const t = only(s.db);
    const w = worker({ taskId: "bw", description: "billing" });
    s.reg.briefs.set("bw", `task: T-${t.id}`);
    s.reg.workers.set(MID, [w]);
    await s.tick();
    writeRecord(record(w, {}));
    s.reg.workers.set(MID, [{ ...w, status: "completed" }]);
    await s.tick();
    expect(getTask(s.db, t.id)!.status).toBe("done");
    expect(readBrain(key).sections.tasks).toEqual([]);
    expect(readHistory(key, 1)[0]).toMatchObject({ source: "brain-update", session: "tasks", ops: [{ op: "done", id: t.extId }] });
    s.dispose();
  });
});

describe("a helper that changed nothing", () => {
  let n = 0;
  /** One owner task in `status`; `start` launches a helper on it, `end` finishes one with what it wrote. */
  function judged(status: "todo" | "in_progress" = "todo") {
    let clock = Date.now();
    const s = setup({ now: () => clock });
    const set = `j${++n}`; // verify records outlive a case
    const id = upsertTask(s.db, { project: "-tmp-proj", cwd: s.repo.dir, title: "owner job", source: "owner", managerId: MID }, "owner:loopback", 1).task.id;
    const workers: WorkerView[] = [];
    const tick = async () => {
      clock += 1000;
      s.reg.workers.set(MID, [...workers]);
      await s.tick();
    };
    const now = () => getTask(s.db, id)!;
    /** The owner moves the task: a status row without a run key. */
    const put = (to: "in_progress" | "done") => {
      clock += 1000;
      const t = now();
      applyStep(s.db, t, { status: to, why: null, history: [{ kind: "status", field: "status", old: t.status, new: to }] }, "owner:loopback", clock);
    };
    const start = async (name: string, type = "critic") => {
      const w = worker({ taskId: `${set}${name}`,type, name: `wkr-${name}`, description: name });
      s.reg.briefs.set(w.taskId, `task: T-${id}`);
      workers.push(w);
      await tick();
      return w;
    };
    const end = async (w: WorkerView, o: Partial<ReportRecord> = {}) => {
      writeRecord(record(w, { at: new Date(clock + 500).toISOString(), cwd: s.repo.dir, ...o }));
      workers[workers.findIndex((x) => x.taskId === w.taskId)] = { ...w, status: "completed" };
      await tick();
    };
    /** Past the next Review check. */
    const check = async () => {
      clock += REVIEW_CHECK_MS;
      await tick();
    };
    /** What a helper that did the work reports, merged in main. */
    const work = (file: string) => ({ commits: [s.repo.commit(file)], files: [file] });
    const assign = (assigneeName: string) => updateFields(s.db, id, { assigneeName }, "owner:loopback", clock);
    if (status === "in_progress") put("in_progress");
    return { ...s, id, now, put, start, end, check, work, assign, workers, tick };
  }

  test("in progress by the owner, a critic ends with nothing: stays in progress, the run ended", async () => {
    const s = judged("in_progress");
    await s.end(await s.start("crit"));
    await s.check();
    expect(s.now().status).toBe("in_progress");
    expect(runsOf(s.db, s.id)[0]!.outcome).toBe("verified");
    expect(runsOf(s.db, s.id)[0]!.endedAt).not.toBeNull();
    s.dispose();
  });

  test("on a todo task the critic was the whole job: it closes", async () => {
    const s = judged();
    await s.end(await s.start("crit"));
    await s.check();
    expect(s.now().status).toBe("done");
    s.dispose();
  });

  test("in progress by the owner, a coder with merged work closes it", async () => {
    const s = judged("in_progress");
    const w = await s.start("code", "coder");
    await s.end(w, s.work("a.ts"));
    await s.check();
    expect(s.now().status).toBe("done");
    s.dispose();
  });

  test("a coder delivered while a critic still ran: the critic's empty end moves it to review", async () => {
    const s = judged("in_progress");
    const code = await s.start("code", "coder");
    const crit = await s.start("crit");
    await s.end(code, s.work("a.ts"));
    expect(s.now().status).toBe("in_progress");
    await s.end(crit);
    expect(["review", "done"]).toContain(s.now().status);
    expect(listHistory(s.db, s.id).items.some((h) => h.kind === "status" && h.new === "review")).toBe(true);
    s.dispose();
  });

  for (const type of ["critic", "coder"]) {
    test(`a todo task on the owner, a ${type} changes nothing: it is his again and stays open`, async () => {
      const s = judged();
      s.assign("owner");
      const w = await s.start("idle", type);
      expect(s.now().assigneeName).toBe("wkr-idle");
      await s.end(w);
      await s.check();
      expect(s.now()).toMatchObject({ assigneeName: "owner", status: "review" });
      s.dispose();
    });
  }

  test("a helper with work keeps the task it took from the owner", async () => {
    const s = judged();
    s.assign("owner");
    await s.end(await s.start("code", "coder"), s.work("a.ts"));
    expect(s.now().assigneeName).toBe("wkr-code");
    s.dispose();
  });

  test("the assignee changed while the critic ran: that value stays", async () => {
    const s = judged();
    s.assign("owner");
    const w = await s.start("crit");
    s.assign("dina");
    await s.end(w);
    expect(s.now().assigneeName).toBe("dina");
    s.dispose();
  });

  test("reopened by the owner: work delivered before the reopen does not count", async () => {
    const s = judged("in_progress");
    await s.end(await s.start("code", "coder"), s.work("a.ts"));
    await s.check();
    expect(s.now().status).toBe("done");
    s.put("done");
    s.put("in_progress");
    await s.end(await s.start("crit"));
    await s.check();
    expect(s.now().status).toBe("in_progress");
    s.dispose();
  });

  test("two critics one after the other: in progress both times", async () => {
    const s = judged("in_progress");
    for (const name of ["one", "two"]) {
      await s.end(await s.start(name));
      await s.check();
      expect(s.now().status).toBe("in_progress");
    }
    s.dispose();
  });

  test("a resumed helper whose earlier part delivered in this spell counts as delivered", async () => {
    const s = judged("in_progress");
    const w = await s.start("code", "coder");
    const other = await s.start("crit");
    await s.end(w, s.work("a.ts"));
    s.workers[0] = w;
    await s.tick();
    expect(runsOf(s.db, s.id).find((r) => r.runKey === w.toolUseId)!.endedAt).toBeNull();
    s.workers[0] = { ...w, status: "completed" };
    await s.tick();
    await s.end(other);
    expect(listHistory(s.db, s.id).items.some((h) => h.kind === "status" && h.new === "review")).toBe(true);
    s.dispose();
  });

  test("a run lost to a restart delivers what its record says", async () => {
    const s = judged("in_progress");
    const w = await s.start("code", "coder");
    writeRecord(record(w, { cwd: s.repo.dir, ...s.work("a.ts") }));
    s.workers.length = 0;
    await s.tick();
    expect(listHistory(s.db, s.id).items.some((h) => h.kind === "status" && h.new === "review")).toBe(true);
    s.dispose();
  });
});
