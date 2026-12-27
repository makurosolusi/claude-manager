import type { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFinish } from "../src/tasks/tasks.finish.ts";
import { gitCheck } from "../src/tasks/tasks.git.ts";
import { startTasks } from "../src/tasks/tasks.host.ts";
import { ownerSaid } from "../src/tasks/tasks.proof.ts";
import type { SyncCtx } from "../src/tasks/tasks.sync.ts";
import { addHistory, getTask, listTasks, runsOf } from "../src/tasks/tasks.store.ts";
import { writeRecord } from "../src/verify/verify.store.ts";
import type { ReportRecord } from "../src/verify/verify.types.ts";
import { fakeReg, MID, record, tempRepo, worker } from "./tasks.fixture.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const DONE_AT = Date.now() - 60_000;
let n = 0;

/**
 * An owner request closed by the finish rule a minute ago, whose one run is then resumed; `committed` dates its first commit.
 * `named`: the message that resumes it names the request (`Task: T-n`).
 */
async function reopened(by = "host", committed?: string, named = true) {
  const repo = tempRepo(dirs);
  const reg = fakeReg([{ id: MID, cwd: repo.dir, projectKey: "-tmp-proj", brainKey: "-tmp-proj", transcriptPath: null }]);
  const dir = mkdtempSync(join(tmpdir(), "tasks-reopen-"));
  dirs.push(dir);
  const t = startTasks({ reg, log: () => undefined, budgetPaused: () => false, dbPath: join(dir, "tasks.db"), everyMs: 3_600_000 });
  const db: Database = t.db!;
  const w = worker({ taskId: `again${++n}` });
  reg.workers.set(MID, [w]);
  await t.tick();
  let sha = repo.commit("page.ts");
  if (committed) {
    const env = { ...process.env, GIT_COMMITTER_DATE: committed };
    expect(Bun.spawnSync(["git", "-C", repo.dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-q", "--amend", "--no-edit"], { env }).exitCode).toBe(0);
    sha = repo.git("rev-parse", "HEAD");
  }
  const report = (o: Partial<ReportRecord> = {}) => writeRecord(record(w, { commits: [sha], files: ["page.ts"], cwd: repo.dir, ...o }));
  report();
  reg.workers.set(MID, [{ ...w, status: "completed" }]);
  await t.tick();
  const id = listTasks(db, {}).items[0]!.id;
  db.run("UPDATE tasks SET kind = 'request', source = 'owner', status = 'done', result = 'The page is tidy.', done_at = ?, unverified = 0 WHERE id = ?", [DONE_AT, id]);
  addHistory(db, id, { kind: "status", field: "status", old: "in_progress", new: "done", why: "every step checked and merged", ref: "auto:b1" }, by, DONE_AT);
  const control = reg.workerControl;
  reg.workerControl = (m) => {
    const c = control(m);
    return { ...c, workers: { ...c.workers, said: () => (named ? `Task: T-${id}` : null) } };
  };
  reg.workers.set(MID, [w]);
  await t.tick();
  expect(getTask(db, id)!.status).toBe(named ? "in_progress" : "done");
  const end = async (o: Partial<ReportRecord> = {}, status: "completed" | "failed" = "completed") => {
    report(o);
    reg.workers.set(MID, [{ ...w, status }]);
    await t.tick();
    return getTask(db, id)!;
  };
  const finish = () => startFinish({ db, host: reg, git: gitCheck(() => undefined), log: () => undefined, now: Date.now, record: () => null, brainDone: () => undefined, since: 0, reviewChecked: new Map() } satisfies SyncCtx);
  /** The host restarted: the helper is gone from its list, and `o` writes a new report first. */
  const lose = async (o?: Partial<ReportRecord>) => {
    if (o) report(o);
    reg.workers.set(MID, []);
    await t.tick();
    return getTask(db, id)!;
  };
  return { db, repo, reg, w, tick: t.tick, id, end, lose, finish, dispose: t.dispose };
}
const asBefore = { status: "done", result: "The page is tidy.", doneAt: DONE_AT, unverified: false };

describe("a late follow-up on a done request", () => {
  test("that changed nothing closes it again with its result, doneAt and Undo", async () => {
    const r = await reopened();
    expect(await r.end()).toMatchObject(asBefore);
    const finish = r.finish();
    expect(finish.closed()).toMatchObject([{ batch: "b1", at: DONE_AT, tasks: [{ id: r.id }] }]);
    finish.handle({ batch: "b1", undo: true, by: "owner:loopback" });
    expect(getTask(r.db, r.id)!.status).toBe("in_progress");
    r.dispose();
  });

  test("resumed without a named task: stays done as it was, the run recorded aside", async () => {
    const r = await reopened("host", undefined, false);
    expect(await r.end()).toMatchObject(asBefore);
    expect(runsOf(r.db, r.id)).toMatchObject([{ aside: true }]);
    r.dispose();
  });

  test("another helper's report goes to review while an aside run is still live", async () => {
    const r = await reopened("host", undefined, false);
    const other = worker({ taskId: `other${++n}` });
    r.reg.briefs.set(other.taskId, `Task: T-${r.id}`);
    r.reg.workers.set(MID, [r.w, other]);
    await r.tick();
    expect(getTask(r.db, r.id)!.status).toBe("in_progress");
    writeRecord(record(other, { commits: [], files: [] }));
    r.reg.workers.set(MID, [r.w, { ...other, status: "completed" }]);
    await r.tick();
    expect(getTask(r.db, r.id)!.status).toBe("review");
    expect(runsOf(r.db, r.id).map((x) => [x.aside, x.endedAt === null])).toEqual([[true, true], [false, false]]);
    r.dispose();
  });

  test("also one he closed himself", async () => {
    const r = await reopened("owner:loopback");
    expect(await r.end()).toMatchObject(asBefore);
    r.dispose();
  });

  const stays: [string, (r: Awaited<ReturnType<typeof reopened>>) => Promise<{ status: string }>][] = [
    ["partial", (r) => r.end({ status: "PARTIAL" })],
    ["with an edit that is not committed", (r) => {
      writeFileSync(join(r.repo.dir, "page.ts"), "changed\n");
      return r.end();
    }],
    ["with a commit that is not on main", (r) => {
      r.repo.git("checkout", "-q", "-b", "side");
      const sha = r.repo.commit("side.ts");
      r.repo.git("checkout", "-q", "main");
      return r.end({ commits: [sha], files: ["side.ts"] });
    }],
    ["after he wrote in the chat", (r) => {
      ownerSaid(r.db, MID, Date.now() + 1000);
      return r.end();
    }],
    ["after he commented on it", (r) => {
      addHistory(r.db, r.id, { kind: "comment", why: "not yet" }, "owner:loopback", Date.now());
      return r.end();
    }],
  ];
  for (const [name, act] of stays) test(`stays in review: ${name}`, async () => {
    const r = await reopened();
    expect((await act(r)).status).toBe("review");
    r.dispose();
  });

  test("that failed does not close", async () => {
    const r = await reopened();
    expect((await r.end({ status: "FAILED" }, "failed")).status).toBe("blocked");
    r.dispose();
  });

  test("lost in a host restart: the report from before the resume does not finish it", async () => {
    const r = await reopened();
    expect((await r.lose()).status).toBe("blocked");
    expect(runsOf(r.db, r.id)[0]).toMatchObject({ outcome: "stopped" });
    r.dispose();
  });

  test("lost in a host restart: a report written after the resume ends it and closes it again", async () => {
    const r = await reopened();
    expect(await r.lose({ at: new Date(Date.now() + 1000).toISOString() })).toMatchObject(asBefore);
    expect(runsOf(r.db, r.id)[0]).toMatchObject({ outcome: "verified" });
    r.dispose();
  });

  /** A commit on a side branch that changes page.ts again. */
  const sideCommit = (r: Awaited<ReturnType<typeof reopened>>) => {
    r.repo.git("checkout", "-q", "-b", "side");
    writeFileSync(join(r.repo.dir, "page.ts"), "tidier\n");
    r.repo.git("commit", "-q", "-am", "tidier");
    const sha = r.repo.git("rev-parse", "HEAD");
    r.repo.git("checkout", "-q", "main");
    return sha;
  };

  test("whose commit was squash-merged closes again", async () => {
    const r = await reopened();
    const sha = sideCommit(r);
    r.repo.git("merge", "-q", "--squash", "side");
    r.repo.git("commit", "-q", "-m", "squashed");
    expect(await r.end({ commits: [sha] })).toMatchObject(asBefore);
    r.dispose();
  });

  test("whose commit is nowhere in main stays in review, also on a file the first work changed", async () => {
    const r = await reopened("host", new Date(Date.now() - 3_600_000).toISOString());
    // The first work's commit stands between the task's start and the resume.
    r.db.run("UPDATE tasks SET created_at = created_at - 7200000 WHERE id = ?", [r.id]);
    expect((await r.end({ commits: [sideCommit(r)] })).status).toBe("review");
    r.dispose();
  });

  test("stays in review: he wrote in the chat after it was done and before the resume", async () => {
    const r = await reopened();
    ownerSaid(r.db, MID, DONE_AT + 1000);
    expect((await r.end()).status).toBe("review");
    r.dispose();
  });

  test("closes again: he wrote before it was done and nothing since", async () => {
    const r = await reopened();
    ownerSaid(r.db, MID, DONE_AT - 1000);
    expect(await r.end()).toMatchObject(asBefore);
    r.dispose();
  });
});
