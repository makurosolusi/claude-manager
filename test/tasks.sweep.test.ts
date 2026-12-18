import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitCheck } from "../src/tasks/tasks.git.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { getTask, upsertTask } from "../src/tasks/tasks.store.ts";
import { sweepMergedReview } from "../src/tasks/tasks.sweep.ts";
import type { SyncCtx } from "../src/tasks/tasks.sync.ts";
import { tempRepo } from "./tasks.fixture.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A sweep context over a fresh tasks.db in a temp dir (never the owner's). */
function ctx(): SyncCtx {
  const d = mkdtempSync(join(tmpdir(), "tasks-sweep-"));
  dirs.push(d);
  return { db: openTasksDb(join(d, "tasks.db")), host: {} as SyncCtx["host"], git: gitCheck(() => undefined), log: () => undefined, now: Date.now,
    record: () => null, brainDone: () => undefined, since: 0, reviewChecked: new Map() };
}
const review = (s: SyncCtx, cwd: string, title: string, branch: string | null) =>
  upsertTask(s.db, { project: "/p", cwd, title, source: "owner", status: "review", branch }, "test", 1_000).task;

describe("sweepMergedReview", () => {
  test("merged and gone branches go to Done; a branch that still exists unmerged, or none, stays in Review", async () => {
    const s = ctx();
    const repo = tempRepo(dirs);
    repo.git("checkout", "-q", "-b", "merged-live");
    repo.commit("a.txt");
    repo.git("checkout", "-q", "-b", "unmerged-live", "main");
    repo.commit("b.txt");
    repo.git("checkout", "-q", "main");
    repo.git("merge", "-q", "--no-ff", "-m", "merge", "merged-live");
    // A merge commit names a branch that was deleted afterwards.
    repo.git("checkout", "-q", "-b", "gone-branch", "main");
    repo.commit("c.txt");
    repo.git("checkout", "-q", "main");
    repo.git("merge", "-q", "--no-ff", "-m", "Merge branch 'gone-branch'", "gone-branch");
    repo.git("branch", "-q", "-D", "gone-branch");

    const mergedLive = review(s, repo.dir, "merged-live", "merged-live");
    const gone = review(s, repo.dir, "gone", "gone-branch");
    const unmerged = review(s, repo.dir, "unmerged", "unmerged-live");
    const neverMade = review(s, repo.dir, "never existed", "no-such-branch");
    const noBranch = review(s, repo.dir, "no branch", null);

    expect(await sweepMergedReview(s)).toBe(2);
    expect(getTask(s.db, mergedLive.id)?.status).toBe("done");
    expect(getTask(s.db, gone.id)?.status).toBe("done");
    expect(getTask(s.db, unmerged.id)?.status).toBe("review");
    expect(getTask(s.db, neverMade.id)?.status).toBe("review");
    expect(getTask(s.db, noBranch.id)?.status).toBe("review");
  });

  test("runs once: a card that turns up later is left alone", async () => {
    const s = ctx();
    const repo = tempRepo(dirs);
    repo.git("branch", "later");
    expect(await sweepMergedReview(s)).toBe(0);
    const t = review(s, repo.dir, "later", "later");
    expect(await sweepMergedReview(s)).toBe(0);
    expect(getTask(s.db, t.id)?.status).toBe("review");
  });
});
