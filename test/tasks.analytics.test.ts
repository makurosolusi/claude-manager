import { afterAll, describe, expect, test } from "bun:test";
import { saveConfig } from "../src/config/config.store.ts";
import { baseConfig } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { taskAnalytics, trackOutcome } from "../src/tasks/tasks.analytics.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { addHistory, endRun, upsertRun, upsertTask } from "../src/tasks/tasks.store.ts";
import { BOUNCE_WHY } from "../src/tasks/tasks.types.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const MIN = 60_000;

/** Two tasks in project a (one done, one open), one in project b; four runs; one bounce. */
function seed() {
  const d = mkdtempSync(join(tmpdir(), "tasks-an-"));
  dirs.push(d);
  const db = openTasksDb(join(d, "tasks.db"));
  const t1 = upsertTask(db, { project: "a", cwd: "/a", title: "one", source: "auto", status: "in_progress" }, "host", 0).task;
  const t2 = upsertTask(db, { project: "a", cwd: "/a", title: "two", source: "auto", status: "in_progress" }, "host", 10 * MIN).task;
  upsertTask(db, { project: "b", cwd: "/b", title: "three", source: "owner" }, "host", 20 * MIN);
  db.run("UPDATE tasks SET status = 'done', done_at = ?, est_min = 30 WHERE id = ?", [50 * MIN, t1.id]);
  const run = (taskId: number, runKey: string, role: string, model: string, startedAt: number) =>
    upsertRun(db, { managerId: "m", runKey, taskId, agentId: null, name: null, role, model, wstatus: "running", link: "auto", rid: null, startedAt });
  run(t1.id, "k1", "coder", "opus", 0);
  endRun(db, "m", "k1", { outcome: "failed", endedAt: 20 * MIN, tokens: 1000 });
  run(t1.id, "k2", "coder", "opus", 25 * MIN);
  endRun(db, "m", "k2", { outcome: "verified", endedAt: 45 * MIN, tokens: 3000 });
  addHistory(db, t1.id, { kind: "status", field: "status", old: "blocked", new: "in_progress", why: BOUNCE_WHY, ref: "k2" }, "host", 25 * MIN);
  run(t1.id, "k3", "reviewer", "sonnet", 45 * MIN);
  endRun(db, "m", "k3", { outcome: "verified", endedAt: 48 * MIN, tokens: 500 });
  run(t2.id, "k4", "coder", "opus", 10 * MIN); // still open
  return db;
}

describe("taskAnalytics", () => {
  test("time, tokens and bounces per task, exact", () => {
    const a = taskAnalytics(seed(), 0, 60 * MIN);
    expect(a.tasks.map((t) => [t.title, t.runs, t.workMin, t.wallMin, t.tokens, t.bounces, t.estMin])).toEqual([
      ["three", 0, null, null, null, 0, null],
      ["two", 1, 50, 50, null, 0, null],
      ["one", 3, 43, 50, 4500, 1, 30],
    ]);
  });

  test("the project filter and since", () => {
    expect(taskAnalytics(seed(), 0, 60 * MIN, "b").tasks.map((t) => t.title)).toEqual(["three"]);
    expect(taskAnalytics(seed(), 15 * MIN, 60 * MIN).tasks.map((t) => t.title)).toEqual(["three"]);
  });

  test("per role and model: verified, failed, bounced, success %, averages; open runs are left out", () => {
    expect(taskAnalytics(seed(), 0, 60 * MIN).roles).toEqual([
      { role: "coder", model: "opus", runs: 2, verified: 1, failed: 1, bounced: 1, successPct: 50, avgTokens: 2000, avgMin: 20 },
      { role: "reviewer", model: "sonnet", runs: 1, verified: 1, failed: 0, bounced: 0, successPct: 100, avgTokens: 500, avgMin: 3 },
    ]);
  });
});

describe("trackOutcome (TrackLine)", () => {
  test("verified → ok; failed, stalled or bounced → wrong; else no line", () => {
    expect(trackOutcome("verified", false)).toBe("ok");
    expect(trackOutcome("verified", true)).toBe("wrong");
    expect(trackOutcome("failed", false)).toBe("wrong");
    expect(trackOutcome("stalled", false)).toBe("wrong");
    expect(trackOutcome("partial", false)).toBeNull();
    expect(trackOutcome(null, false)).toBeNull();
  });
});

describe("visible: hidden projects", () => {
  useTempHome();

  test("are left out of every aggregate; without visible nothing changes", async () => {
    await saveConfig({ ...baseConfig(), hiddenProjects: ["/a"] });
    const db = seed();
    const shown = taskAnalytics(db, 0, 60 * MIN, undefined, true);
    expect(shown.tasks.map((t) => t.title)).toEqual(["three"]);
    expect(shown.roles).toEqual([]);
    expect(taskAnalytics(db, 0, 60 * MIN).tasks).toHaveLength(3);
    expect(taskAnalytics(db, 0, 60 * MIN).roles).toHaveLength(2);
  });
});
