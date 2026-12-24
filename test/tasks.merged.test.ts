import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { gitCheck, type GitCheck } from "../src/tasks/tasks.git.ts";
import { fire, REVIEW_CHECK_MS, REVIEW_RECHECK_MS, REVIEW_STUCK_MS, syncReview, type SyncCtx } from "../src/tasks/tasks.sync.ts";
import { endRun, getTask, listHistory, upsertRun, upsertTask } from "../src/tasks/tasks.store.ts";
import { STUCK_WHY, type RunEvidence } from "../src/tasks/tasks.types.ts";
import { fakeReg, MID, tempRepo } from "./tasks.fixture.ts";

// Merged work leaves Review by itself, also after its worktree was removed. test-only

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A Review step whose helper edited `page.txt` in a worktree; its record names a commit only when `named`. */
function setup(o: { named?: boolean; source?: "manager" | "owner" } = {}) {
  const repo = tempRepo(dirs);
  const data = mkdtempSync(join(tmpdir(), "tasks-merged-"));
  dirs.push(data);
  const tree = join(repo.dir, ".claude/worktrees/agent-x");
  writeFileSync(join(repo.dir, ".git/info/exclude"), ".claude/\n");
  repo.git("worktree", "add", "-q", "-b", "agent-x", tree);
  const startedAt = Date.now() - 60_000;
  writeFileSync(join(tree, "page.txt"), "helper\n");
  repo.git("-C", tree, "add", "page.txt");
  repo.git("-C", tree, "commit", "-q", "-m", "page");
  const sha = repo.git("-C", tree, "rev-parse", "HEAD");

  const db = openTasksDb(join(data, "tasks.db"));
  let clock = Date.now();
  const asked: string[] = [];
  const real = gitCheck(() => undefined);
  const git: GitCheck = {
    ...real,
    merged: (...a) => (asked.push("merged"), real.merged(...a)),
    cleanInBase: (...a) => (asked.push("clean"), real.cleanInBase(...a)),
    allInBase: (...a) => (asked.push("all"), real.allInBase(...a)),
  };
  const s: SyncCtx = { db, host: fakeReg([]), git, log: () => undefined, now: () => clock, record: () => null, brainDone: () => undefined, since: 0, reviewChecked: new Map() };
  const owner = o.source === "owner";
  const task = upsertTask(db, { project: "-tmp-proj", cwd: repo.dir, managerId: MID, title: "change the page", source: o.source ?? "manager", ...(owner ? { kind: "request" as const } : {}), status: "review" }, "host", clock).task;
  const evidence: RunEvidence = { label: "DONE", status: "DONE", need: "none", commits: o.named ? [sha] : [], files: [join(tree, "page.txt")] };
  upsertRun(db, { managerId: MID, runKey: "r1", taskId: task.id, agentId: "a1", name: null, role: "coder", model: null, wstatus: "completed", link: "explicit", rid: null, startedAt, evidence, commits: evidence.commits });
  endRun(db, MID, "r1", { outcome: "verified", endedAt: Date.now(), tokens: null });

  return {
    s, repo, tree, asked, id: task.id,
    wait: (ms: number) => { clock += ms; },
    merge: () => repo.git("merge", "-q", "--no-ff", "-m", "Merge the page", "agent-x"),
    remove: () => {
      repo.git("worktree", "remove", "--force", tree);
      repo.git("branch", "-q", "-D", "agent-x");
    },
    review: async () => {
      clock += REVIEW_CHECK_MS;
      await syncReview(s);
      return getTask(db, task.id)!;
    },
    held: () => listHistory(db, task.id).items.filter((h) => h.kind === "held").map((h) => h.why),
  };
}

describe("merged work leaves Review", () => {
  test.each([true, false])("merged and the folder gone → done (commit named in the record: %p)", async (named) => {
    const r = setup({ named });
    r.merge();
    r.remove();
    expect((await r.review()).status).toBe("done");
  });

  describe("merged on this computer, origin not pushed yet", () => {
    /** origin/HEAD stays where main was before the work, as in a repo nobody pushed. */
    const unpushed = (o: Parameters<typeof setup>[0] = {}) => {
      const r = setup(o);
      r.repo.git("update-ref", "refs/remotes/origin/main", "main");
      r.repo.git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
      return r;
    };
    /** The manager marked it completed while the work was not in main yet; later it merged and removed the folder. */
    const heldThenMerged = async (o: Parameters<typeof setup>[0] = {}) => {
      const r = unpushed(o);
      await fire(r.s, r.id, { kind: "completed" }, "host");
      expect(r.held()).toEqual(["uncommitted"]);
      r.merge();
      r.remove();
      return r;
    };

    test("the held step closes by itself and its history says so", async () => {
      const r = await heldThenMerged();
      expect((await r.review()).status).toBe("done");
      expect(listHistory(r.s.db, r.id).items.find((h) => h.kind === "status" && h.new === "done")?.why).toBe(`closed by itself: was held as "uncommitted", the check passes now`);
    });

    test("never while a run of it is running", async () => {
      const r = await heldThenMerged();
      upsertRun(r.s.db, { managerId: MID, runKey: "r2", taskId: r.id, agentId: "a2", name: null, role: "qc", model: null, wstatus: "running", link: "explicit", rid: null, startedAt: Date.now() });
      expect((await r.review()).status).toBe("review");
    });

    test.each(["blocked", "in_progress"] as const)("never after it moved to %s", async (status) => {
      const r = await heldThenMerged();
      r.s.db.run("UPDATE tasks SET status = ? WHERE id = ?", [status, r.id]);
      expect((await r.review()).status).toBe(status);
    });

    test("never an unverified one", async () => {
      const r = await heldThenMerged();
      r.s.db.run("UPDATE task_runs SET evidence = json_set(evidence, '$.need', 'verify') WHERE task_id = ?", [r.id]);
      expect((await r.review()).status).toBe("review");
    });

    test("never one parked on the owner", async () => {
      const r = await heldThenMerged();
      r.s.db.run("UPDATE tasks SET assignee_name = 'owner' WHERE id = ?", [r.id]);
      expect((await r.review()).status).toBe("review");
    });

    test("never while the file has uncommitted changes, so git cannot vouch for it", async () => {
      const r = await heldThenMerged();
      writeFileSync(join(r.repo.dir, "page.txt"), "half done\n");
      expect((await r.review()).status).toBe("review");
    });

    test("never when the work was not merged", async () => {
      const r = unpushed();
      await fire(r.s, r.id, { kind: "completed" }, "host");
      r.remove();
      expect((await r.review()).status).toBe("review");
    });
  });

  test("not merged and the folder gone → held", async () => {
    const r = setup();
    r.remove();
    expect((await r.review()).status).toBe("review");
  });

  test("somebody else's commit on the same file does not count while the helper's branch is unmerged", async () => {
    const r = setup();
    r.repo.git("worktree", "remove", "--force", r.tree);
    r.repo.commit("page.txt");
    expect((await r.review()).status).toBe("review");
  });

  test("somebody else's commit does not stand for a named commit that is not merged", async () => {
    const r = setup({ named: true });
    r.repo.git("worktree", "remove", "--force", r.tree);
    r.repo.commit("page.txt");
    expect((await r.review()).status).toBe("review");
  });

  test("a folder that still stands, with no commit known, stays", async () => {
    const r = setup();
    r.merge();
    expect((await r.review()).status).toBe("review");
  });

  test("looked at again after a merge; git is not asked while the main branch stands still, but once a day", async () => {
    const r = setup();
    await r.review();
    const first = r.asked.length;
    expect(first).toBeGreaterThan(0);
    await r.review();
    await r.review();
    expect(r.asked.length).toBe(first);
    r.wait(REVIEW_RECHECK_MS);
    await r.review();
    expect(r.asked.length).toBeGreaterThan(first);
    r.merge();
    r.remove();
    expect((await r.review()).status).toBe("done");
  });

  test("the same reason is written to the history once", async () => {
    const r = setup();
    for (let i = 0; i < 3; i++) await fire(r.s, r.id, { kind: "completed" }, "host");
    r.wait(REVIEW_STUCK_MS);
    await r.review();
    await r.review();
    expect(getTask(r.s.db, r.id)!.why).toBe(`${STUCK_WHY}: uncommitted`);
    expect(r.held()).toEqual(["uncommitted"]);
  });

  test("an owner request with merged work drops the stale reason; its close stays with the finish rule", async () => {
    const r = setup({ source: "owner" });
    r.wait(REVIEW_STUCK_MS);
    expect((await r.review()).why).toBe(`${STUCK_WHY}: uncommitted`);
    r.merge();
    r.remove();
    expect(await r.review()).toMatchObject({ status: "review", why: null });
  });
});
