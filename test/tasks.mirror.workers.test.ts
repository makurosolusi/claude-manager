import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startTasks } from "../src/tasks/tasks.host.ts";
import { getTask, listTasks, runsOf } from "../src/tasks/tasks.store.ts";
import { writeRecord } from "../src/verify/verify.store.ts";
import { callLine, fakeReg, MID, record, resultLine, tempRepo, worker } from "./tasks.fixture.ts";

// A manager's TaskCreate'd task follows its worker's events (repro of the owner's "Tasks page does not mirror worker status"). test-only

const dirs: string[] = [];
let seq = 0;
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A ticker whose manager has TaskCreate'd "Write the lexer" as #1 and whose worker brief names `Task: #1`. */
async function setup(extra: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "tasks-mirror-"));
  dirs.push(dir);
  const transcript = join(dir, "mgr.jsonl");
  writeFileSync(transcript, `${callLine("c1", "TaskCreate", { subject: "Write the lexer", description: "tokens" })}\n${resultLine("c1", "Task #1 created successfully: Write the lexer")}\n${extra.map((l) => `${l}\n`).join("")}`);
  const repo = tempRepo(dirs);
  const reg = fakeReg([{ id: MID, cwd: repo.dir, projectKey: "-tmp-proj", brainKey: "-tmp-proj", transcriptPath: transcript }]);
  const t = startTasks({ reg, log: () => undefined, budgetPaused: () => false, dbPath: join(dir, "tasks.db"), everyMs: 3_600_000 });
  const id = `m${++seq}`;
  reg.briefs.set(id, "Task: #1\nGoal: write the lexer\nDone when: tests pass");
  // A fresh agent id per test: verify records are keyed by its first characters and outlive the run.
  const w = worker({ taskId: id, agentId: crypto.randomUUID().replaceAll("-", ""), description: "implement tokenizer", name: "wkr-coder-01" });
  const task = () => listTasks(t.db!, {}).items.find((x) => x.extId === "1")!;
  return { ...t, db: t.db!, reg, repo, w, task, transcript };
}

describe("a TaskCreate'd task mirrors its worker", () => {
  test("launch → in_progress on the same row, no second task", async () => {
    const s = await setup();
    await s.tick();
    expect(s.task().status).toBe("todo");
    s.reg.workers.set(MID, [s.w]);
    await s.tick();
    expect(listTasks(s.db, {}).items).toHaveLength(1);
    expect(s.task()).toMatchObject({ status: "in_progress", assigneeName: "wkr-coder-01" });
    expect(runsOf(s.db, s.task().id)[0]).toMatchObject({ link: "explicit" });
    s.dispose();
  });

  test("completed with a merged DONE record → done", async () => {
    const s = await setup();
    s.reg.workers.set(MID, [s.w]);
    await s.tick();
    const sha = s.repo.commit("lexer.ts");
    writeRecord(record(s.w, { commits: [sha], files: [join(s.repo.dir, "lexer.ts")], cwd: s.repo.dir }));
    s.reg.workers.set(MID, [{ ...s.w, status: "completed", endedAt: new Date().toISOString() }]);
    await s.tick();
    expect(s.task().status).toBe("done");
    s.dispose();
  });

  test("failed → blocked", async () => {
    const s = await setup();
    s.reg.workers.set(MID, [s.w]);
    await s.tick();
    s.reg.workers.set(MID, [{ ...s.w, status: "failed" }]);
    await s.tick();
    expect(s.task()).toMatchObject({ status: "blocked", why: "worker failed" });
    s.dispose();
  });

  test("stopped (killed) → todo with the stop reason", async () => {
    const s = await setup();
    s.reg.workers.set(MID, [s.w]);
    await s.tick();
    s.reg.workers.set(MID, [{ ...s.w, status: "stopped", by: "manager" }]);
    await s.tick();
    expect(s.task()).toMatchObject({ status: "todo", why: "stopped by manager" });
    s.dispose();
  });

  test("a resumed worker takes the task back to in_progress", async () => {
    const s = await setup();
    s.reg.workers.set(MID, [s.w]);
    await s.tick();
    s.reg.workers.set(MID, [{ ...s.w, status: "stopped", by: "owner" }]);
    await s.tick();
    expect(s.task().status).toBe("todo");
    s.reg.workers.set(MID, [{ ...s.w, status: "running", by: null }]);
    await s.tick();
    expect(s.task().status).toBe("in_progress");
    expect(getTask(s.db, s.task().id)!.why).toBeNull();
    s.dispose();
  });

  test("a manager that marked the task in_progress before delegating still gets the link (no Task: line in the brief)", async () => {
    const s = await setup([callLine("u1", "TaskUpdate", { taskId: "1", status: "in_progress" })]);
    s.reg.briefs.set(s.w.taskId, "Goal: write the lexer for the parser\nDone when: tests pass");
    s.reg.workers.set(MID, [{ ...s.w, description: "Write the lexer" }]);
    await s.tick();
    expect(listTasks(s.db, {}).items.map((t) => [t.title, t.status, t.source])).toEqual([["Write the lexer", "in_progress", "manager"]]);
    expect(runsOf(s.db, s.task().id)).toHaveLength(1);
    s.reg.workers.set(MID, [{ ...s.w, description: "Write the lexer", status: "failed" }]);
    await s.tick();
    expect(s.task().status).toBe("blocked");
    s.dispose();
  });
});
