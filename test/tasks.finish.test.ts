import { afterAll, describe, expect, test } from "bun:test";
import type { Database, SQLQueryBindings } from "bun:sqlite";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { addQuestion, answerQuestion, closeQuestion } from "../src/tasks/questions.store.ts";
import { renameRequest } from "../src/tasks/tasks.inbox.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import {
  ASK_QUIET_MS, ASK_STALE_MS, BOOT_QUIET_MS, CHECKS_PER_TICK, FINISH_CHECK_MS, FINISH_QUIET_MS, FINISH_UNDO_MS, FINISHED_SWEEP, startFinish,
} from "../src/tasks/tasks.finish.ts";
import { gitCheck, type GitCheck } from "../src/tasks/tasks.git.ts";
import { lastSaid, ownerSaid } from "../src/tasks/tasks.proof.ts";
import { startTasks } from "../src/tasks/tasks.host.ts";
import { fileRows } from "../src/tasks/tasks.inbox.ts";
import { addWishes, settleWishes } from "../src/tasks/tasks.wishes.ts";
import { addHistory, applyStep, endRun, getTask, listHistory, listTasks, runsOf, setOrigin, updateFields, upsertRun, upsertTask, type NewTask } from "../src/tasks/tasks.store.ts";
import { createPromises } from "../src/telegram/telegram.promises.ts";
import type { SyncCtx } from "../src/tasks/tasks.sync.ts";
import { isOpen, type RunEvidence, type RunOutcome, type Task, type TaskStatus } from "../src/tasks/tasks.types.ts";
import { fakeReg, MID, tempRepo } from "./tasks.fixture.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const dbPath = () => {
  const d = mkdtempSync(join(tmpdir(), "tasks-finish-"));
  dirs.push(d);
  return join(d, "tasks.db");
};
const T0 = 1_800_000_000_000;
const BY = "owner:loopback";
const PROJECT = "-tmp-proj";
let runNo = 0;

const evidence = (o: Partial<RunEvidence> = {}): RunEvidence => ({ label: "DONE", status: "DONE", need: "verify", resolved: { how: "review", at: "", ref: "" }, commits: ["merged"], files: ["a.ts"], ...o });
const add = (db: Database, t: Partial<NewTask>, at: number): Task => upsertTask(db, { project: PROJECT, cwd: "/tmp/proj", managerId: MID, title: "a task", source: "manager", ...t }, "host", at).task;
/** A run on the task that ended at `at`; `outcome` null = still going. */
function ran(db: Database, taskId: number, at: number, e: RunEvidence | null = evidence(), outcome: RunOutcome | null = "verified", started = at): string {
  const runKey = `run-${++runNo}`;
  upsertRun(db, { managerId: MID, runKey, taskId, agentId: runKey, name: null, role: "coder", model: null, wstatus: "completed", link: "explicit", rid: null, startedAt: started, evidence: e, commits: e?.commits ?? [] });
  if (outcome) endRun(db, MID, runKey, { outcome, endedAt: at, tokens: null });
  return runKey;
}
const move = (db: Database, id: number, to: TaskStatus, by: string, at: number) => {
  const t = getTask(db, id)!;
  applyStep(db, t, { status: to, why: null, history: [{ kind: "status", field: "status", old: t.status, new: to }] }, by, at);
};
/** An owner request whose two steps are done, checked and merged. */
function finished(db: Database, at: number, title = "tidy the page", status: TaskStatus = "in_progress") {
  const request = add(db, { title, source: "owner", kind: "request", status }, at);
  const steps = ["one", "two"].map((n) => add(db, { title: n, parentId: request.id, status: "done" }, at));
  for (const s of steps) ran(db, s.id, at, evidence()); // one commit for both: two requests stay within one tick's git questions
  return { request, steps };
}

/** The rule over a real database, a fake clock and a git that knows one merged commit. The one-time sweep has run already. */
async function setup(o: { path?: string; since?: number; swept?: boolean; gone?: boolean } = {}) {
  let clock = T0;
  const asked: string[] = [];
  const open = new Set<string>();
  const logs: string[] = [];
  let during: (() => void) | null = null;
  const git: GitCheck = {
    merged: async (_root, sha) => { asked.push(sha); during?.(); return sha.startsWith("merged"); },
    branchMerged: async () => { asked.push("branch"); return true; },
    cleanInBase: async (_root, files) => { asked.push("clean"); return files.every((f) => f.endsWith("/a.ts")); }, // the main branch holds a.ts
    allInBase: async (_root, files) => { asked.push("clean"); return files.every((f) => f.endsWith("/a.ts")); },
    ownCommit: async (_root, sha) => sha.startsWith("merged"),
    unmerged: async () => false,
    tip: async () => null,
    unignored: async (_root, files) => [...files],
    branch: async () => null,
  };
  // `gone`: the chat of the requests no longer exists, so he is asked about them after a day.
  const reg = Object.assign(fakeReg(o.gone ? [] : [{ id: MID, cwd: "/tmp/proj", projectKey: PROJECT, brainKey: PROJECT, transcriptPath: null }]),{ workNow: (id: string) => ({ working: open.has(id) }) });
  const db = openTasksDb(o.path ?? dbPath());
  const s: SyncCtx = { db, host: reg, git, log: (l) => logs.push(l), now: () => clock, record: () => null, brainDone: () => undefined, since: o.since ?? 0, reviewChecked: new Map() };
  const finish = startFinish(s);
  if (o.swept !== false) await finish.tick();
  return { db, s, finish, reg, asked, open, logs, now: () => clock, wait: (ms: number) => { clock += ms; }, during: (fn: (() => void) | null) => { during = fn; },
    status: (id: number) => getTask(db, id)!.status };
}
type Rig = Awaited<ReturnType<typeof setup>>;
const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    if (err instanceof CliError) return err.reason;
    throw err;
  }
  return "ok";
};

describe("a proven request closes by itself", () => {
  test("a message the host filed holds it for a day, and a rename is no change", async () => {
    const r = await setup();
    const { request } = finished(r.db, T0);
    r.db.run("INSERT INTO task_inbox (manager_id, project, cwd, channel, msg_uuid, text, at, state, filed_by) VALUES (?,?,'/tmp/proj','web','u-host','masih rusak',?,'question','host')", [MID, PROJECT, T0]);
    r.wait(FINISH_QUIET_MS);
    renameRequest(r.db, { id: request.id, title: "Tidy the whole page", by: BY }, r.now());
    await r.finish.tick();
    expect(r.status(request.id)).toBe("in_progress");
    r.wait(24 * 3_600_000 - FINISH_QUIET_MS);
    renameRequest(r.db, { id: request.id, title: "Tidy the page again", by: BY }, r.now()); // would restart the quiet time if it counted
    await r.finish.tick();
    expect(r.status(request.id)).toBe("done");
  });

  test("ten minutes after the last change, as the host, with the batch in its history", async () => {
    const r = await setup();
    const { request } = finished(r.db, T0);
    r.wait(FINISH_QUIET_MS - 1);
    await r.finish.tick();
    expect(r.status(request.id)).toBe("in_progress");
    r.wait(1);
    await r.finish.tick();
    expect(r.status(request.id)).toBe("done");
    const row = listHistory(r.db, request.id).items[0]!;
    const [shown] = r.finish.closed();
    expect(row).toMatchObject({ kind: "status", by: "host", old: "in_progress", new: "done", why: "every step checked and merged", ref: `auto:${shown!.batch}` });
    expect(getTask(r.db, request.id)!.result).toBe("checked");
    expect(shown).toMatchObject({ at: r.now(), tasks: [{ id: request.id, title: "tidy the page" }] });
    expect(r.finish.asks().items).toEqual([]);
  });

  test("a request in review with a step in review does not close by itself", async () => {
    const r = await setup();
    const { request } = finished(r.db, T0, "tidy the page", "review");
    const step = add(r.db, { parentId: request.id, status: "review" }, T0);
    ran(r.db, step.id, T0);
    r.wait(FINISH_QUIET_MS);
    for (let i = 0; i < 4; i++) await r.finish.tick();
    expect([r.status(request.id), r.status(step.id)]).toEqual(["review", "review"]);
  });

  test("an open plan document does not hold it, and closes with it", async () => {
    const r = await setup();
    const { request } = finished(r.db, r.now());
    const plan = add(r.db, { title: "the plan", parentId: request.id, status: "backlog", kind: "plan" }, r.now());
    r.wait(FINISH_QUIET_MS);
    await r.finish.tick();
    expect([r.status(request.id), r.status(plan.id)]).toEqual(["done", "done"]);
  });

  test("an open step of a plan under it holds it", async () => {
    const r = await setup();
    const { request } = finished(r.db, T0);
    const plan = add(r.db, { title: "the plan", parentId: request.id, status: "backlog", kind: "plan" }, T0);
    const step = add(r.db, { title: "left to do", parentId: plan.id, status: "todo", kind: "step" }, T0);
    r.wait(FINISH_QUIET_MS);
    await r.finish.tick();
    expect([r.status(request.id), r.status(step.id)]).toEqual(["in_progress", "todo"]);
  });

  test("a request without steps closes on its own run, and a cancelled step does not hold it", async () => {
    const r = await setup();
    const alone = add(r.db, { title: "one small thing", source: "owner", kind: "request", status: "review" }, T0);
    const key = ran(r.db, alone.id, T0, evidence(), "unverified");
    const { request } = finished(r.db, T0);
    add(r.db, { title: "dropped", parentId: request.id, status: "cancelled" }, T0);
    r.wait(FINISH_QUIET_MS);
    await r.finish.tick();
    expect([r.status(alone.id), r.status(request.id)]).toEqual(["done", "done"]);
    expect(runsOf(r.db, alone.id).find((x) => x.runKey === key)!.outcome).toBe("verified"); // checked after it ended
  });
});

describe("each rule failing alone keeps it open", () => {
  type Case = [name: string, make: (r: Rig) => number, before?: (r: Rig, id: number) => void];
  const plain = (r: Rig) => finished(r.db, T0).request.id;
  const withRun = (e: RunEvidence | null, outcome: RunOutcome | null = "verified") => (r: Rig) => {
    const f = finished(r.db, T0);
    ran(r.db, f.steps[1]!.id, T0 + 1, e, outcome);
    return f.request.id;
  };
  const ask = (r: Rig, taskId: number | null) => addQuestion(r.db, { managerId: MID, project: PROJECT, taskId, text: "Blue or green?", recommend: null, options: [], askedAt: T0, source: "tool" });
  const cases: Case[] = [
    ["1: not a request", (r) => { const t = add(r.db, { source: "owner", status: "in_progress" }, T0); ran(r.db, t.id, T0); return t.id; }],
    ["1: not the owner's", (r) => { const t = add(r.db, { source: "manager", kind: "request", status: "in_progress" }, T0); ran(r.db, t.id, T0); return t.id; }],
    ["2: no run at all", (r) => add(r.db, { source: "owner", kind: "request", status: "in_progress" }, T0).id],
    ["2: a step is open", (r) => { const f = finished(r.db, T0); const x = add(r.db, { parentId: f.request.id, status: "review" }, T0); ran(r.db, x.id, T0); return f.request.id; }],
    ["2: a step of a step is open", (r) => { const f = finished(r.db, T0); const x = add(r.db, { parentId: f.steps[0]!.id, status: "todo" }, T0); ran(r.db, x.id, T0); return f.request.id; }],
    ["3: a run is going", withRun(evidence(), null)],
    ["3: not checked", withRun(evidence({ resolved: undefined }))],
    ["3: labelled unverified", withRun(evidence({ resolved: { how: "labelled-unverified", at: "", ref: "" } }))],
    ["3: not merged", withRun(evidence({ commits: ["merged", "elsewhere"] }))],
    ["3: not committed", withRun(evidence({ commits: [], files: ["b.ts"] }))],
    ["3: the last report says failed", withRun(evidence({ status: "FAILED", need: "none", resolved: undefined, commits: [], files: [] }), "failed")],
    ["3: the last report says partial", withRun(evidence({ status: "PARTIAL" }), "partial")],
    ["4: a step was closed on the manager's word", (r) => { const f = finished(r.db, T0); add(r.db, { parentId: f.request.id, status: "done" }, T0); return f.request.id; }],
    ["4: a step's only run failed without a report", (r) => { const f = finished(r.db, T0); const x = add(r.db, { parentId: f.request.id, status: "done" }, T0); ran(r.db, x.id, T0, null, "failed"); ran(r.db, f.steps[0]!.id, T0 + 1); return f.request.id; }],
    ["5: a question on it is open", plain, (r, id) => void ask(r, id)],
    ["5: a question of its chat is open", plain, (r) => void ask(r, null)],
    ["5: his answer did not reach the manager yet", plain, (r, id) => void answerQuestion(r.db, ask(r, id).id, "blue", BY, T0)],
    ["5: it is parked on him", plain, (r, id) => void updateFields(r.db, id, { assigneeName: "owner" }, "host", T0)],
    ["5: a turn is open", plain, (r) => void r.open.add(MID)],
    ["5: something was written on it just now", plain, (r, id) => void addHistory(r.db, id, { kind: "comment", new: "wait" }, BY, T0 + FINISH_QUIET_MS)],
    ["6: he reopened it", (r) => { const f = finished(r.db, T0); move(r.db, f.request.id, "done", "manager:x", T0); move(r.db, f.request.id, "in_progress", BY, T0); return f.request.id; }],
  ];
  for (const [name, make, before] of cases) test(name, async () => {
    const r = await setup();
    const id = make(r);
    before?.(r, id);
    const good = finished(r.db, T0, "a good one");
    r.wait(FINISH_QUIET_MS);
    for (let i = 0; i < 4; i++) await r.finish.tick();
    expect(r.status(id)).toBe("in_progress");
    // The rule itself ran: a good one beside it closed, unless the whole chat waits.
    const chatHeld = r.open.size > 0 || name.includes("of its chat");
    expect(r.status(good.request.id)).toBe(chatHeld ? "in_progress" : "done");
  });

  test("once the reason is gone it closes", async () => {
    const r = await setup();
    const { request } = finished(r.db, T0);
    const q = addQuestion(r.db, { managerId: MID, project: PROJECT, taskId: request.id, text: "Blue or green?", recommend: null, options: [], askedAt: T0, source: "tool" });
    r.open.add(MID);
    r.wait(FINISH_QUIET_MS);
    await r.finish.tick();
    r.open.clear();
    await r.finish.tick();
    expect(r.status(request.id)).toBe("in_progress");
    closeQuestion(r.db, q.id, "host", "gone", r.now());
    await r.finish.tick();
    expect(r.status(request.id)).toBe("done");
  });

  test("a change while git is asked keeps it open", async () => {
    const r = await setup();
    const { request } = finished(r.db, T0);
    r.wait(FINISH_QUIET_MS);
    r.during(() => { addHistory(r.db, request.id, { kind: "comment", new: "one more thing" }, BY, r.now()); r.during(null); });
    await r.finish.tick();
    expect(r.status(request.id)).toBe("in_progress");
  });
});

describe("a wish without an answer", () => {
  test("holds a proven request and is what he is asked about; his own close is not refused", async () => {
    for (const swept of [true, false]) {
      const r = await setup({ swept, gone: true });
      const { request } = finished(r.db, T0);
      addWishes(r.db, request.id, ["Dark mode"], "host", T0);
      r.wait(ASK_QUIET_MS);
      await r.finish.tick();
      await r.finish.tick();
      expect([swept, r.status(request.id)]).toEqual([swept, "in_progress"]);
      expect(r.finish.asks().items.map((x) => x.why)).toEqual(["a wish without an answer"]);
      r.finish.handle({ ids: [request.id], by: BY });
      expect(r.status(request.id)).toBe("done");
    }
  });

  test("a request that still needs its list does not close by itself", async () => {
    const r = await setup();
    const { request } = finished(r.db, T0);
    r.db.run("INSERT INTO task_inbox (manager_id, project, cwd, channel, msg_uuid, text, at, state, task_id) VALUES (?,?,'/tmp/proj','web','u-long',?,?,'filed',?)", [MID, PROJECT, "x".repeat(401), T0, request.id]);
    r.wait(FINISH_QUIET_MS);
    await r.finish.tick();
    expect(r.status(request.id)).toBe("in_progress");
    addWishes(r.db, request.id, ["Dark mode"], "host", r.now());
    settleWishes(r.db, request.id, [{ n: 1, state: "done" }], "host", r.now());
    r.wait(FINISH_CHECK_MS);
    await r.finish.tick();
    expect(r.status(request.id)).toBe("done");
  });
});

describe("sent back by him: only a run that ended later proves it finished", () => {
  type Mark = [name: string, start: TaskStatus, act: (r: Rig, f: ReturnType<typeof finished>, at: number) => void];
  const merged = (r: Rig, id: number, at: number, stillWrong = false) => {
    const row = r.db.query<{ id: number }, SQLQueryBindings[]>("INSERT INTO task_inbox (manager_id, project, cwd, channel, msg_uuid, text, at) VALUES (?,?,'/tmp/proj','web',?,'still broken',?) RETURNING id").get(MID, PROJECT, crypto.randomUUID(), at)!;
    fileRows({ db: r.db, now: () => at }, { ids: [row.id], action: "merge", into: id, by: `manager:${MID}`, stillWrong });
  };
  const marks: Mark[] = [
    ...(["in_progress", "todo", "blocked", "backlog"] as const).map((to): Mark => [`Review to ${to}`, "review", (r, f, at) => move(r.db, f.request.id, to, BY, at)]),
    ["in progress to todo, from his phone", "in_progress", (r, f, at) => move(r.db, f.request.id, "todo", "telegram:42", at)],
    ["a finished step he opened, that the manager closed again", "in_progress", (r, f, at) => { move(r.db, f.steps[0]!.id, "todo", BY, at); move(r.db, f.steps[0]!.id, "done", `manager:${MID}`, at); }],
    ["his comment", "in_progress", (r, f, at) => void addHistory(r.db, f.request.id, { kind: "comment", new: "still broken" }, BY, at)],
    ["his comment on a step", "in_progress", (r, f, at) => void addHistory(r.db, f.steps[1]!.id, { kind: "comment", new: "still broken" }, "telegram:42", at)],
    ["his message merged into it by the manager", "in_progress", (r, f, at) => merged(r, f.request.id, at)],
    ["his message merged into it as still wrong", "in_progress", (r, f, at) => merged(r, f.request.id, at, true)],
    ["his message merged into a step, which the manager then closed", "in_progress", (r, f, at) => {
      move(r.db, f.steps[0]!.id, "review", "host", T0);
      merged(r, f.steps[0]!.id, at);
      move(r.db, f.steps[0]!.id, "done", `manager:${MID}`, at);
    }],
  ];
  for (const [name, start, act] of marks) test(name, async () => {
    for (const swept of [true, false]) {
      const r = await setup({ swept });
      const f = finished(r.db, T0, "tidy the page", start);
      act(r, f, T0 + 1000);
      r.wait(FINISH_QUIET_MS + 1000);
      await r.finish.tick(); // with the old pile not done yet, this is that pass
      r.wait(ASK_QUIET_MS);
      await r.finish.tick();
      expect([swept, isOpen(r.status(f.request.id)), r.finish.asks()]).toEqual([swept, true, { items: [], complete: true }]);
      ran(r.db, f.steps[0]!.id, r.now());
      r.wait(FINISH_QUIET_MS);
      await r.finish.tick();
      expect([swept, r.status(f.request.id)]).toEqual([swept, "done"]);
    }
  });

  test("a message of his that nobody filed yet holds what would close by itself, for a day at most and only in its chat; filed as something else it lets go", async () => {
    for (const swept of [true, false]) {
      const say = (r: Rig, chat = MID) => r.db.query<{ id: number }, SQLQueryBindings[]>("INSERT INTO task_inbox (manager_id, project, cwd, channel, msg_uuid, text, at) VALUES (?,?,'/tmp/proj','web',?,'masih rusak',?) RETURNING id").get(chat, PROJECT, crypto.randomUUID(), r.now())!.id;
      const r = await setup({ swept });
      const { request } = finished(r.db, T0);
      say(r, "another-chat");
      r.wait(FINISH_QUIET_MS);
      const id = say(r);
      await r.finish.tick();
      await r.finish.tick();
      expect([swept, r.status(request.id)]).toEqual([swept, "in_progress"]);
      fileRows({ db: r.db, now: r.now }, { ids: [id], action: "question", answer: "it works now", force: true, by: `manager:${MID}` });
      r.wait(FINISH_CHECK_MS);
      await r.finish.tick();
      expect([swept, r.status(request.id)]).toEqual([swept, "done"]);
    }
    const r = await setup();
    const { request } = finished(r.db, T0);
    r.db.run("INSERT INTO task_inbox (manager_id, project, cwd, channel, msg_uuid, text, at) VALUES (?,?,'/tmp/proj','web','u-old','masih rusak',?)", [MID, PROJECT, T0]);
    r.wait(24 * 3_600_000 - 1);
    await r.finish.tick();
    expect(r.status(request.id)).toBe("in_progress");
    r.wait(FINISH_CHECK_MS);
    await r.finish.tick();
    expect(r.status(request.id)).toBe("done");
  });

  test("what does not send it back lets it close: a step he marked done, a comment of the manager", async () => {
    const r = await setup();
    const f = finished(r.db, T0);
    move(r.db, f.steps[0]!.id, "review", "host", T0);
    move(r.db, f.steps[0]!.id, "done", BY, T0 + 1000);
    addHistory(r.db, f.request.id, { kind: "comment", new: "all merged" }, `manager:${MID}`, T0 + 1000);
    r.wait(FINISH_QUIET_MS + 1000);
    await r.finish.tick();
    expect(r.status(f.request.id)).toBe("done");
  });
});

describe("many old questions", () => {
  /** 20,000 settled questions of this chat, as months of use leave them. */
  const fill = (db: Database) => void db.run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 20000)
    INSERT INTO owner_questions (manager_id, project, text, asked_at, state, answer, by, closed_at, delivery_uuid, delivered_at)
    SELECT ?, ?, 'Old question ' || i || '?', ? - i, 'answered', 'yes', 'owner:loopback', ? - i, 'u' || i, ? - i FROM n`, [MID, PROJECT, T0, T0, T0]);

  test("do not slow the list of 100 requests down", async () => {
    const r = await setup();
    for (let i = 0; i < 100; i++) finished(r.db, T0, `request ${i}`);
    fill(r.db);
    r.finish.asks();
    const took = Array.from({ length: 5 }, () => { const from = performance.now(); r.finish.asks(); return performance.now() - from; });
    expect(Math.min(...took)).toBeLessThan(40); // about 6 ms here, 130 ms when every request reads every settled question
  });

  test("one unreadable question holds up no request", async () => {
    const r = await setup();
    const { request } = finished(r.db, T0);
    r.db.run("INSERT INTO owner_questions (manager_id, project, text, asked_at) VALUES (?, ?, x'00ff', ?)", [MID, PROJECT, T0]);
    r.wait(FINISH_QUIET_MS);
    await r.finish.tick();
    expect(r.status(request.id)).toBe("done");
  });
});

describe("git", () => {
  test("a merge that is not on the main branch is no proof, also when the task's branch is main; on main it is", async () => {
    const r = await setup();
    r.s.git = gitCheck(() => undefined);
    const repo = tempRepo(dirs);
    repo.git("checkout", "-q", "-b", "work");
    const sha = repo.commit("work.txt");
    repo.git("checkout", "-q", "-b", "side", "main");
    repo.git("merge", "-q", "--no-ff", "-m", "Merge branch 'work'", "work");
    const request = add(r.db, { title: "side work", source: "owner", kind: "request", status: "review", cwd: repo.dir, branch: "main" }, T0);
    ran(r.db, request.id, T0, evidence({ commits: [sha], files: ["work.txt"] }), "verified", Date.now() - 60_000);
    r.wait(FINISH_QUIET_MS);
    await r.finish.tick();
    expect(r.status(request.id)).toBe("review");
    repo.git("checkout", "-q", "main");
    repo.git("merge", "-q", "--no-ff", "-m", "merge", "work");
    r.wait(FINISH_CHECK_MS - 1);
    await r.finish.tick();
    expect(r.status(request.id)).toBe("review"); // looked at every ten minutes at most
    r.wait(1);
    await r.finish.tick();
    expect(r.status(request.id)).toBe("done");
  });

  test("five checks per tick at most, and a request that needs more still gets through", async () => {
    const r = await setup();
    const big = add(r.db, { title: "a long one", source: "owner", kind: "request", status: "review" }, T0);
    ran(r.db, big.id, T0, evidence({ commits: Array.from({ length: 12 }, (_, i) => `merged${i}`) }));
    const { request } = finished(r.db, T0);
    r.wait(FINISH_QUIET_MS);
    const per: number[] = [];
    for (let i = 0; i < 4; i++) {
      const before = r.asked.length;
      await r.finish.tick();
      per.push(r.asked.length - before);
    }
    expect(Math.max(...per)).toBe(CHECKS_PER_TICK);
    expect([r.status(big.id), r.status(request.id)]).toEqual(["done", "done"]);
    const own = r.asked.filter((x) => x !== "merged" && x !== "clean");
    expect(new Set(own).size).toBe(own.length); // no check twice
  });

  test("a slow git holds the tick, not the host", async () => {
    const r = await setup();
    const { request } = finished(r.db, T0);
    r.wait(FINISH_QUIET_MS);
    let release = () => {};
    r.s.git.merged = () => new Promise((ok) => { release = () => ok(true); });
    const tick = r.finish.tick();
    await Bun.sleep(0);
    expect(r.finish.asks().items).toEqual([]);
    expect(r.finish.handle({ ids: [request.id], by: BY }).tasks[0]!.status).toBe("done");
    r.s.git.merged = async () => true;
    release();
    await tick;
    expect(listHistory(r.db, request.id).items.filter((h) => h.kind === "status")).toHaveLength(1); // closed once, by him
    expect(r.finish.closed()).toEqual([]);
  });

  test("nothing is judged in the first two minutes of a host: a chat may still be coming back", async () => {
    const r = await setup({ since: T0, swept: false });
    const { request } = finished(r.db, T0 - FINISH_QUIET_MS);
    r.wait(BOOT_QUIET_MS - 1);
    await r.finish.tick();
    expect(r.status(request.id)).toBe("in_progress");
    r.wait(1);
    await r.finish.tick();
    expect(r.status(request.id)).toBe("done");
  });
});

describe("Undo", () => {
  async function closed(status: TaskStatus = "in_progress") {
    const r = await setup();
    const a = finished(r.db, T0, "first one", status).request;
    const b = finished(r.db, T0, "second one", "todo").request;
    r.wait(FINISH_QUIET_MS);
    await r.finish.tick();
    const batch = r.finish.closed()[0]!.batch;
    return { r, a, b, batch };
  }

  test("restores the exact old statuses, tells the manager, and they never close again", async () => {
    const { r, a, b, batch } = await closed("review");
    expect(r.finish.closed()).toHaveLength(1);
    const res = r.finish.handle({ batch, undo: true, by: BY });
    expect([res.batch, res.tasks.map((t) => [t.id, t.status, t.doneAt])]).toEqual([batch, [[a.id, "review", null], [b.id, "todo", null]]]);
    expect(r.finish.closed()).toEqual([]);
    await Bun.sleep(0);
    expect(r.reg.held).toHaveLength(1);
    expect(r.reg.held[0]!.text).toContain("first one");
    for (let i = 0; i < 5; i++) {
      r.wait(ASK_QUIET_MS);
      await r.finish.tick();
    }
    expect([r.status(a.id), r.status(b.id)]).toEqual(["review", "todo"]);
  });

  test("also after the board moved on: what he or a worker moved since stays, the rest goes back", async () => {
    const { r, a, b, batch } = await closed();
    move(r.db, a.id, "todo", BY, r.now());
    add(r.db, { title: "something new" }, r.now());
    addHistory(r.db, b.id, { kind: "comment", new: "nice" }, BY, r.now());
    expect(r.finish.closed()[0]!.tasks.map((t) => t.id)).toEqual([b.id]);
    expect(r.finish.handle({ batch, undo: true, by: BY }).tasks.map((t) => [t.id, t.status])).toEqual([[b.id, "todo"]]);
    expect(r.status(a.id)).toBe("todo");
  });

  test("a blocked request gets its reason back", async () => {
    const r = await setup();
    const { request } = finished(r.db, T0);
    applyStep(r.db, getTask(r.db, request.id)!, { status: "blocked", why: "no key", history: [{ kind: "status", field: "status", old: "in_progress", new: "blocked", why: "no key" }] }, "host", T0);
    r.wait(FINISH_QUIET_MS);
    await r.finish.tick();
    expect(r.status(request.id)).toBe("done");
    r.finish.handle({ batch: r.finish.closed()[0]!.batch, undo: true, by: BY });
    expect(getTask(r.db, request.id)).toMatchObject({ status: "blocked", why: "no key" });
  });

  test("two dashboards: the second Undo is told it is over; an old batch never touches a newer close", async () => {
    const { r, a, batch } = await closed();
    r.finish.handle({ batch, undo: true, by: BY });
    expect(code(() => r.finish.handle({ batch, undo: true, by: "telegram:42" }))).toBe("conflict");
    r.finish.handle({ ids: [a.id], by: BY });
    expect(code(() => r.finish.handle({ batch, undo: true, by: BY }))).toBe("conflict");
    expect(r.status(a.id)).toBe("done");
  });

  test("for 24 hours, by the owner only, for a batch that exists", async () => {
    const { r, a, batch } = await closed();
    expect(code(() => r.finish.handle({ batch, undo: true, by: "manager:x" }))).toBe("invalid");
    expect(code(() => r.finish.handle({ batch: "nope", undo: true, by: BY }))).toBe("not_found");
    expect(code(() => r.finish.handle({ batch, by: BY }))).toBe("invalid");
    expect(code(() => r.finish.handle({ by: BY }))).toBe("invalid");
    r.wait(FINISH_UNDO_MS + 1);
    expect(r.finish.closed()).toEqual([]);
    expect(code(() => r.finish.handle({ batch, undo: true, by: BY }))).toBe("conflict");
    expect(r.status(a.id)).toBe("done");
  });

  test("a phone's Undo counts as his: it never closes again", async () => {
    const { r, a, batch } = await closed();
    r.finish.handle({ batch, undo: true, by: "telegram:42" });
    r.wait(FINISH_CHECK_MS * 2);
    await r.finish.tick();
    expect(r.status(a.id)).toBe("in_progress");
  });
});

describe("what cannot be proven is asked once", () => {
  /** Steps done, one of them not merged. */
  function unproven(r: Rig, e = evidence({ commits: ["elsewhere"] })) {
    const f = finished(r.db, T0);
    ran(r.db, f.steps[0]!.id, T0, e);
    return f.request;
  }

  test("after a quiet day, with a key that changes only when the request does", async () => {
    const r = await setup({ gone: true });
    const request = unproven(r);
    r.wait(ASK_QUIET_MS - 1);
    await r.finish.tick();
    expect(r.finish.asks()).toEqual({ items: [], complete: true });
    r.wait(1);
    const first = r.finish.asks();
    expect(first).toEqual({ complete: true, items: [{ id: request.id, key: `finished:${request.id}:${T0}`, managerId: MID, project: PROJECT, title: "tidy the page", moved: T0, why: "merge not detected" }] });
    r.wait(FINISH_CHECK_MS);
    await r.finish.tick();
    expect(r.finish.asks()).toEqual(first);
    addHistory(r.db, request.id, { kind: "comment", new: "still going" }, BY, r.now());
    expect(r.finish.asks().items).toEqual([]);
  });

  test("a step closed on the manager's word asks too; uncommitted, running, a question and an open turn do not", async () => {
    const r = await setup({ gone: true });
    const word = add(r.db, { title: "by word", source: "owner", kind: "request", status: "in_progress" }, T0);
    add(r.db, { parentId: word.id, status: "done" }, T0);
    const dirty = unproven(r, evidence({ commits: [], files: ["b.ts"] }));
    const live = finished(r.db, T0).request;
    ran(r.db, live.id, T0, null, null);
    const asked = unproven(r);
    addQuestion(r.db, { managerId: MID, project: PROJECT, taskId: asked.id, text: "Push it?", recommend: null, options: [], askedAt: T0, source: "tool" });
    for (const ms of [ASK_QUIET_MS, ASK_STALE_MS]) {
      r.wait(ms);
      await r.finish.tick();
      await r.finish.tick();
      expect(r.finish.asks()).toMatchObject({ complete: true, items: [{ id: word.id }] });
      expect(r.status(dirty.id)).toBe("in_progress");
    }
    r.open.add(MID);
    expect(r.finish.asks().items).toEqual([]);
  });

  test("nothing moved for 14 days: asked, whatever its steps; not a day earlier", async () => {
    const r = await setup();
    const idle = add(r.db, { title: "never started", source: "owner", kind: "request" }, T0);
    r.wait(ASK_STALE_MS - 1);
    expect(r.finish.asks().items).toEqual([]);
    r.wait(1);
    expect(r.finish.asks().items.map((x) => [x.id, x.why])).toEqual([[idle.id, "no change for 14 days"]]);
  });

  test("a new host says its list is not complete until it looked", async () => {
    const path = dbPath();
    const r = await setup({ path, gone: true });
    unproven(r);
    r.wait(ASK_QUIET_MS);
    const again = startFinish(r.s);
    expect(again.asks()).toEqual({ items: [], complete: false });
    await again.tick();
    expect(again.asks()).toMatchObject({ complete: true, items: [{ why: "merge not detected" }] });
  });

  test("Undo of his own Close puts it back on the list as it was; proven meanwhile, it closes by itself ten minutes later", async () => {
    const r = await setup({ gone: true });
    const request = unproven(r);
    r.wait(ASK_QUIET_MS);
    await r.finish.tick();
    const before = r.finish.asks();
    expect(before.items).toHaveLength(1);
    const { batch } = r.finish.handle({ ids: [request.id], by: BY });
    r.wait(60_000);
    await r.finish.tick();
    expect(r.finish.asks().items).toEqual([]);
    r.finish.handle({ batch, undo: true, by: BY });
    await r.finish.tick();
    expect(r.finish.asks()).toEqual(before);
    expect(code(() => r.finish.handle({ batch, undo: true, by: BY }))).toBe("conflict");
    r.s.git.merged = async () => true;
    r.wait(FINISH_QUIET_MS - 1);
    await r.finish.tick();
    expect(r.status(request.id)).toBe("in_progress");
    r.wait(FINISH_CHECK_MS);
    await r.finish.tick();
    expect(r.status(request.id)).toBe("done");
  });

  test("a finished one he closed and took back does not close under his hand", async () => {
    const r = await setup();
    const { request } = finished(r.db, T0);
    r.wait(FINISH_QUIET_MS);
    const { batch } = r.finish.handle({ ids: [request.id], by: BY });
    r.finish.handle({ batch, undo: true, by: BY });
    await r.finish.tick();
    expect(r.status(request.id)).toBe("in_progress");
  });

  test("his Close and his Undo wait as a note for the chat's next turn and start none, even while it is idle", async () => {
    const r = await setup();
    const a = unproven(r);
    const { batch } = r.finish.handle({ ids: [a.id], by: BY });
    r.finish.handle({ batch, undo: true, by: BY });
    await Bun.sleep(0);
    expect(r.reg.held.map((n) => [n.id, n.text.includes("tidy the page")])).toEqual([[MID, true], [MID, true]]);
    expect([r.reg.notes, r.reg.sent]).toEqual([[], []]); // a worker note goes out as a turn when the chat is idle
  });

  test("Close all: closes what still waits, skips what runs again, and the second dashboard hears it is done", async () => {
    const r = await setup();
    const a = unproven(r);
    const b = unproven(r);
    ran(r.db, b.id, T0, null, null);
    const done = r.finish.handle({ ids: [a.id, b.id], by: "telegram:42" });
    expect(done.tasks.map((t) => [t.id, t.status])).toEqual([[a.id, "done"]]);
    expect(listHistory(r.db, a.id).items[0]).toMatchObject({ by: "telegram:42", old: "in_progress", new: "done" });
    expect(code(() => r.finish.handle({ ids: [a.id], by: BY }))).toBe("conflict");
    expect(code(() => r.finish.handle({ ids: [b.id], by: BY }))).toBe("conflict");
    expect(code(() => r.finish.handle({ ids: [999], by: BY }))).toBe("not_found");
    expect(code(() => r.finish.handle({ ids: [add(r.db, {}, T0).id], by: BY }))).toBe("invalid");
    expect(r.finish.closed()).toEqual([]); // only what closed by itself
    expect(r.finish.handle({ batch: done.batch, undo: true, by: BY }).tasks[0]!.status).toBe("in_progress");
  });
});

describe("the old pile", () => {
  const sweeps = (db: Database) => db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM task_sweeps WHERE name = ?").get(FINISHED_SWEEP)!.n;

  test("closes the proven ones as one batch without the wait, leaves the rest, and runs once ever", async () => {
    const path = dbPath();
    const r = await setup({ path, swept: false });
    const good = [1, 2, 3, 4].map((n) => finished(r.db, T0, `old ${n}`).request);
    const bad = finished(r.db, T0, "not merged");
    ran(r.db, bad.steps[0]!.id, T0, evidence({ commits: ["elsewhere"] }));
    await r.finish.tick(); // five checks are not enough for all of them
    expect(good.map((g) => r.status(g.id))).toEqual(good.map(() => "in_progress"));
    for (let i = 0; i < 3; i++) await r.finish.tick();
    expect(r.finish.closed().map((c) => c.tasks.length)).toEqual([4]);
    expect(r.status(bad.request.id)).toBe("in_progress");
    expect(sweeps(r.db)).toBe(1);
    const late = finished(r.db, T0, "late").request;
    await r.finish.tick();
    await startFinish(r.s).tick();
    expect(r.status(late.id)).toBe("in_progress"); // from here on the ten minutes count
  });

  test("a restart in the middle closes nothing twice and still makes one batch", async () => {
    const r = await setup({ swept: false });
    const good = [1, 2, 3, 4].map((n) => finished(r.db, T0, `old ${n}`).request);
    await r.finish.tick();
    expect(sweepsOr0(r.db)).toBe(0);
    const again = startFinish(r.s);
    for (let i = 0; i < 3; i++) await again.tick();
    expect(again.closed().map((c) => c.tasks.length)).toEqual([4]);
    // The host that was replaced finishes its own pass late: the marker is taken, so it closes nothing.
    again.handle({ batch: again.closed()[0]!.batch, undo: true, by: BY });
    for (let i = 0; i < 3; i++) await r.finish.tick();
    expect(good.map((g) => r.status(g.id))).toEqual(good.map(() => "in_progress"));
    expect(sweeps(r.db)).toBe(1);
  });

  test("tells nobody on Telegram; a request that closes later the normal way does, also one he took back from the pass", async () => {
    const r = await setup({ swept: false });
    const origin = { channel: "telegram" as const, chatRef: "the-chat" };
    const old = finished(r.db, T0, "old work").request;
    setOrigin(r.db, old.id, origin);
    const told: string[] = [];
    const seen = new Set<string>();
    const call = async (verb: string, a: { id: number }) => (verb === "tasks.get" ? { history: listHistory(r.db, a.id).items } : { items: listTasks(r.db, { status: ["done"] }).items });
    const promises = createPromises({
      call: call as never, push: () => undefined, followUp: (_m, text, _d, keys) => void (told.push(text), keys.forEach((k) => seen.add(k))), follow: { seen: (_m, k) => seen.has(k), sent: () => undefined },
      reminded: { seen: () => true, add: () => undefined } as never, remindAll: () => false, chatRef: () => "the-chat", now: r.now, reminders: async () => [],
    });
    await r.finish.tick();
    expect(r.status(old.id)).toBe("done");
    await promises.tick();
    expect(told).toEqual([]);

    const fresh = finished(r.db, r.now(), "new work").request;
    setOrigin(r.db, fresh.id, origin);
    r.wait(FINISH_CHECK_MS);
    await r.finish.tick();
    await promises.tick();
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("new work");

    r.finish.handle({ batch: r.finish.closed().find((c) => c.tasks[0]!.id === old.id)!.batch, undo: true, by: BY });
    move(r.db, old.id, "done", BY, r.now());
    await promises.tick();
    expect(told[1]).toContain("old work");
  });
  const sweepsOr0 = (db: Database) => (db.query("SELECT 1 FROM sqlite_master WHERE name = 'task_sweeps'").get() ? sweeps(db) : 0);
});

describe("what the host saw of the result: edits in the main branch", () => {
  const since = () => Date.now() - 60_000;
  /** A request with one run on a real repo, judged after the quiet time. */
  async function judged(make: (repo: ReturnType<typeof tempRepo>) => Partial<RunEvidence>, ended = T0) {
    const r = await setup();
    r.s.git = gitCheck(() => undefined);
    const repo = tempRepo(dirs);
    const request = add(r.db, { title: "change the page", source: "owner", kind: "request", status: "review", cwd: repo.dir }, T0);
    ran(r.db, request.id, ended, evidence({ commits: [], files: [], ...make(repo) }), "verified", since());
    r.wait(FINISH_QUIET_MS);
    await r.finish.tick();
    return r.status(request.id);
  }
  /** Writes `file` in a worktree of the project, committed there when `commit`. */
  function worktree(repo: ReturnType<typeof tempRepo>, commit: boolean) {
    const dir = join(repo.dir, ".claude/worktrees/w1");
    repo.git("worktree", "add", "-q", "-b", "w1", dir);
    writeFileSync(join(dir, "page.txt"), "helper\n");
    if (!commit) return { file: join(dir, "page.txt"), sha: "" };
    repo.git("-C", dir, "add", "page.txt");
    repo.git("-C", dir, "commit", "-q", "-m", "page");
    return { file: join(dir, "page.txt"), sha: repo.git("-C", dir, "rev-parse", "HEAD") };
  }

  test("an old or another's hash proves nothing while the edit is not committed", async () => {
    expect(await judged((repo) => {
      const old = repo.git("rev-parse", "HEAD");
      writeFileSync(join(repo.dir, "init.txt"), "changed\n");
      return { commits: [old], files: [join(repo.dir, "init.txt")] };
    })).toBe("review");
  });

  test("an old hash with a file that never reached the main branch stays", async () => {
    expect(await judged((repo) => ({ commits: [repo.git("rev-parse", "HEAD")], files: [join(repo.dir, "never.txt")] }))).toBe("review");
  });

  test("a squash merge closes", async () => {
    expect(await judged((repo) => {
      const w = worktree(repo, true);
      repo.git("merge", "-q", "--squash", "w1");
      repo.git("commit", "-q", "-m", "squashed");
      return { commits: [w.sha], files: [w.file] };
    })).toBe("done");
  });

  test("somebody else's change to the same file does not stand for work left in a worktree", async () => {
    for (const commit of [false, true]) {
      expect(await judged((repo) => {
        const w = worktree(repo, commit);
        repo.commit("page.txt"); // pulled from somebody else
        return { commits: commit ? [w.sha] : [], files: [w.file] };
      })).toBe("review");
    }
  });

  test.each(["/tmp/scratch/notes.md", "/home/x/.claude/memory/notes.md", "../sibling/a.ts"])("a helper that wrote only outside the project (%s) is not held for a commit, but needs the answer", async (file) => {
    const r = await setup({ gone: true });
    r.s.git = gitCheck(() => undefined);
    const repo = tempRepo(dirs);
    const t = add(r.db, { title: "explain the page", source: "owner", kind: "request", status: "review", cwd: repo.dir }, T0);
    ran(r.db, t.id, T0, evidence({ commits: [], files: [file] }));
    r.wait(ASK_QUIET_MS);
    await r.finish.tick();
    expect(r.finish.asks().items.map((x) => x.why)).toEqual(["no answer in the chat yet"]);
  });

  test("a note outside the project and a gitignored file beside the merged work do not hold it", async () => {
    for (const commits of [false, true]) {
      expect(await judged((repo) => {
        writeFileSync(join(repo.dir, ".gitignore"), "local.log\n");
        repo.git("add", ".gitignore");
        repo.git("commit", "-q", "-m", "ignore");
        writeFileSync(join(repo.dir, "local.log"), "noise\n");
        repo.commit("page.txt");
        const head = repo.git("rev-parse", "HEAD");
        return { commits: commits ? [head] : [], files: [join(repo.dir, "page.txt"), join(repo.dir, "local.log"), "/home/x/.claude/memory/notes.md"] };
      }, since())).toBe("done"); // ended before the merge, which is what a run without a commit is judged by
    }
  });

  test("every file the run edited must have reached the main branch, not half of them", async () => {
    expect(await judged((repo) => {
      repo.commit("page.txt");
      return { commits: [repo.git("rev-parse", "HEAD")], files: [join(repo.dir, "page.txt"), join(repo.dir, "never.txt")] };
    })).toBe("review");
  });

  test("a commit from before the run is not its own: work left in a worktree stays", async () => {
    expect(await judged((repo) => {
      const env = { ...process.env, GIT_COMMITTER_DATE: "2020-01-01T00:00:00Z" };
      writeFileSync(join(repo.dir, "page.txt"), "old\n");
      repo.git("add", "page.txt");
      Bun.spawnSync(["git", "-C", repo.dir, "commit", "-q", "-m", "long ago"], { env });
      const old = repo.git("rev-parse", "HEAD");
      const w = worktree(repo, false);
      repo.commit("page.txt"); // pulled from somebody else
      return { commits: [old], files: [w.file] };
    })).toBe("review");
  });
});

describe("what the host saw of the result: an answer, for a request without edits", () => {
  const line = (at: number, content: unknown[], o: Record<string, unknown> = {}) => JSON.stringify({ type: "assistant", timestamp: new Date(at).toISOString(), message: { content }, ...o });
  const said = (at: number, o: Record<string, unknown> = {}, text = "Here is why.") => line(at, [{ type: "text", text }], o);
  const tool = (at: number) => line(at, [{ type: "tool_use", id: "t", name: "TodoWrite", input: {} }]);
  const user = (at: number, content: string, o: Record<string, unknown> = {}) => JSON.stringify({ type: "user", timestamp: new Date(at).toISOString(), message: { content }, ...o });
  const noteText = (agent: string) => `<task-notification>\n<task-id>${agent}</task-id>\n<status>completed</status>\n</task-notification>`;
  /** The end of a helper as the chat gets it; "LAST" stands for the request's last helper. */
  const note = (at = T0 + 1500, agent = "LAST") => user(at, noteText(agent), { origin: { kind: "task-notification" } });
  const queued = (prompt: string, o: Record<string, unknown> = {}) => JSON.stringify({ type: "attachment", attachment: { type: "queued_command", prompt, ...o } });
  /** A question of his whose helper ended at T0 + 1000, with `lines` as the manager's transcript. "u-1" is his message filed on it. */
  async function asked(lines: string[], o: { live?: boolean } = {}) {
    const r = await setup();
    const path = dbPath().replace("tasks.db", "chat.jsonl");
    r.reg.managers[0]!.transcriptPath = path;
    const t = add(r.db, { title: "why is it slow", source: "owner", kind: "request", status: "in_progress" }, T0);
    const key = ran(r.db, t.id, T0 + 1000, evidence({ need: "none", resolved: undefined, commits: [], files: [] }), o.live ? null : "verified");
    r.db.run("INSERT INTO task_inbox (manager_id, project, cwd, channel, msg_uuid, text, at, state, task_id) VALUES (?,?,'/tmp/proj','web','u-1','why is it slow',?,'filed',?)", [MID, PROJECT, T0, t.id]);
    writeFileSync(path, lines.map((l) => `${l.replaceAll("LAST", key)}\n`).join(""));
    return { r, id: t.id, path };
  }
  const judge = async (x: Awaited<ReturnType<typeof asked>>) => {
    x.r.wait(FINISH_QUIET_MS + 2000);
    await x.r.finish.tick();
    return x.r.status(x.id);
  };

  test("an answered question closes, and can be undone", async () => {
    const x = await asked([note(), said(T0 + 2000)]);
    expect(await judge(x)).toBe("done");
    expect(getTask(x.r.db, x.id)!.result).toBe("answered");
    x.r.finish.handle({ batch: x.r.finish.closed()[0]!.batch, undo: true, by: BY });
    expect(getTask(x.r.db, x.id)!.result).toBeNull();
    x.r.wait(FINISH_CHECK_MS);
    await x.r.finish.tick();
    expect(x.r.status(x.id)).toBe("in_progress"); // his Undo stays
  });

  test.each([
    ["a DONE without edits and nothing said", []],
    ["said before the helper ended", [note(T0 + 100), said(T0 + 500)]],
    ["a helper's own text", [note(), said(T0 + 2000, { isSidechain: true })]],
    ["an API error", [note(), said(T0 + 2000, { isApiErrorMessage: true })]],
    ["a message into the chat", [note(), user(T0 + 2000, "done, says another device")]],
    ["the answer to another device", [note(), user(T0 + 2000, "status?", { uuid: "other", origin: { kind: "peer" }, isMeta: true }), said(T0 + 3000)]],
    ["the answer to a schedule, added after the turn ended", [note(), said(T0 + 500, {}, ""), line(T0 + 600, [], { message: { content: [], stop_reason: "end_turn" } }), user(T0 + 2000, "check the build", { isMeta: true }), said(T0 + 3000)]],
    ["a note of another task", [note(T0 + 1500, "another-agent"), said(T0 + 2000)]],
    ["the first words after a handover", [user(T0 + 1500, "Continue from this handover."), said(T0 + 2000)]],
    ["another device wrote into the turn", [note(), queued("and the logs?", { origin: { kind: "peer" } }), said(T0 + 2000)]],
    ["a turn he stopped", [note(), said(T0 + 2000), user(T0 + 2500, "[Request interrupted by user]")]],
    ["a question back to him", [note(), said(T0 + 2000, {}, "I found two causes. Shall I fix both?")]],
    ["a question back with a closing mark", [note(), said(T0 + 2000, {}, "Mau yang mana (**biru atau hijau?**)")]],
  ])("stays: %s", async (_name, lines) => {
    expect(await judge(await asked(lines))).toBe("in_progress");
  });

  test.each([
    ["words before more tool calls of the same turn", [note(), said(T0 + 2000), tool(T0 + 3000)]],
    ["a turn he began with a message on this request", [user(T0 + 1500, "so?", { uuid: "u-1", origin: { kind: "human" } }), said(T0 + 2000)]],
    ["the helper's end arriving inside that turn", [user(T0 + 500, "so?", { uuid: "u-1" }), queued(noteText("LAST"), { commandMode: "task-notification" }), said(T0 + 2000)]],
    ["a later turn of another device leaves the answer", [note(), said(T0 + 2000), user(T0 + 3000, "hello", { origin: { kind: "peer" } }), said(T0 + 4000, {}, "Which one?")]],
  ])("closes: %s", async (_name, lines) => {
    expect(await judge(await asked(lines))).toBe("done");
  });

  test("a chat is read once per tick, however many requests wait on it", async () => {
    const x = await asked([]);
    const two = add(x.r.db, { title: "and why is it red", source: "owner", kind: "request", status: "in_progress" }, T0);
    ran(x.r.db, two.id, T0 + 1000, evidence({ need: "none", resolved: undefined, commits: [], files: [] }));
    rmSync(x.path);
    await judge(x);
    expect(x.r.logs.filter((l) => l.includes("looking for the answer"))).toHaveLength(1);
  });

  test("he wrote again after the answer: it stays until the next answer", async () => {
    const x = await asked([note(), said(T0 + 2000)]);
    ownerSaid(x.r.db, MID, T0 + 3000);
    expect(await judge(x)).toBe("in_progress");
    appendFileSync(x.path, `${user(T0 + 3000, "and now?", { uuid: "u-1" })}\n${said(T0 + 4000)}\n`);
    x.r.wait(FINISH_CHECK_MS);
    await x.r.finish.tick();
    expect(x.r.status(x.id)).toBe("done");
  });

  test("a helper still running holds it", async () => {
    expect(await judge(await asked([note(), said(T0 + 2000)], { live: true }))).toBe("in_progress");
  });
});

describe("inside the task ticker", () => {
  test("every message of his is noted, also one the inbox skips; a backfilled one is not", () => {
    const reg = fakeReg([{ id: MID, cwd: "/tmp/proj", projectKey: PROJECT, brainKey: PROJECT, transcriptPath: null }]);
    const t = startTasks({ reg, log: () => undefined, budgetPaused: () => false, dbPath: dbPath(), now: () => T0, everyMs: 3_600_000 });
    t.dispose();
    const send = (uuid: string, channel: string) => (t.handlers["tasks.capture"] as (a: unknown) => unknown)({ managerId: MID, uuid, text: "ok", channel });
    send("u1", "backfill");
    expect(lastSaid(t.db!, MID)).toBe(0);
    send("u2", "web");
    expect(lastSaid(t.db!, MID)).toBe(T0);
  });

  test("a request in Review waits for the one rule, and one he reopened stays open through the review check", async () => {
    let clock = T0;
    const repo = tempRepo(dirs);
    const reg = fakeReg([{ id: MID, cwd: repo.dir, projectKey: PROJECT, brainKey: PROJECT, transcriptPath: null }]);
    const t = startTasks({ reg, log: () => undefined, budgetPaused: () => false, dbPath: dbPath(), now: () => clock, everyMs: 3_600_000 });
    t.dispose();
    const db = t.db!;
    clock += BOOT_QUIET_MS;
    await t.tick(); // the sweep, on an empty board
    const request = add(db, { title: "tidy the page", source: "owner", kind: "request", status: "review", cwd: repo.dir }, clock);
    ran(db, request.id, clock, evidence({ commits: [repo.commit("a.ts")] }), "verified", Date.now() - 60_000);
    clock += FINISH_QUIET_MS - 1;
    await t.tick();
    expect(getTask(db, request.id)!.status).toBe("review");
    clock += 1;
    await t.tick();
    expect(getTask(db, request.id)!.status).toBe("done");
    (t.handlers["tasks.finish"] as (a: unknown) => unknown)({ batch: t.finish.closed()[0]!.batch, undo: true, by: BY });
    for (let i = 0; i < 3; i++) {
      clock += FINISH_CHECK_MS;
      await t.tick();
    }
    expect(getTask(db, request.id)!.status).toBe("review");
  });
});
