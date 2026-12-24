import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitCheck } from "../src/tasks/tasks.git.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const git = (cwd: string, ...args: string[]): string => {
  const r = Bun.spawnSync(["git", "-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args]);
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
};
const commit = (cwd: string, file: string, text: string, msg: string) => {
  writeFileSync(join(cwd, file), text);
  git(cwd, "add", file);
  git(cwd, "commit", "-q", "-m", msg);
  return git(cwd, "rev-parse", "HEAD");
};
/** A repo on main with one commit. */
function repo(): string {
  const d = mkdtempSync(join(tmpdir(), "tasks-git-"));
  dirs.push(d);
  git(d, "init", "-q", "-b", "main");
  commit(d, "a.txt", "a\n", "init");
  return d;
}

describe("gitCheck.merged", () => {
  test("a branch commit is unmerged until it is merged into main", async () => {
    const d = repo();
    git(d, "checkout", "-q", "-b", "feature");
    const sha = commit(d, "b.txt", "b\n", "feature work");
    git(d, "checkout", "-q", "main");
    const g = gitCheck(() => undefined);
    expect(await g.merged(d, sha)).toBe(false);
    git(d, "merge", "-q", "--no-ff", "-m", "merge", "feature");
    expect(await g.merged(d, sha)).toBe(true);
  });

  test("a local merge counts while origin/HEAD still points at the old base", async () => {
    const d = repo();
    git(d, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(d, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    const sha = commit(d, "c.txt", "c\n", "on main, not pushed");
    expect(await gitCheck(() => undefined).merged(d, sha)).toBe(true);
  });

  test("a cherry-picked (rebased) commit counts through git cherry", async () => {
    const d = repo();
    git(d, "checkout", "-q", "-b", "feature");
    const sha = commit(d, "d.txt", "d\n", "picked work");
    git(d, "checkout", "-q", "main");
    commit(d, "e.txt", "e\n", "main moves on");
    git(d, "cherry-pick", sha);
    expect(Bun.spawnSync(["git", "-C", d, "merge-base", "--is-ancestor", sha, "main"]).exitCode).toBe(1);
    expect(await gitCheck(() => undefined).merged(d, sha)).toBe(true);
  });

  test("an unknown sha is not merged", async () => {
    expect(await gitCheck(() => undefined).merged(repo(), "0123456789abcdef0123456789abcdef01234567")).toBe(false);
  });
});

describe("gitCheck.branchMerged", () => {
  test("a live branch is merged only when its tip is in main", async () => {
    const d = repo();
    const g = gitCheck(() => undefined);
    git(d, "checkout", "-q", "-b", "feature");
    const tip = commit(d, "b.txt", "b\n", "feature work");
    git(d, "checkout", "-q", "main");
    expect(await g.branchMerged(d, "feature", tip)).toBe(false);
    git(d, "merge", "-q", "--no-ff", "-m", "merge", "feature");
    expect(await g.branchMerged(d, "feature", tip)).toBe(true);
  });

  test("a deleted branch counts when its head is in main or a merge commit names it, not otherwise", async () => {
    const d = repo();
    const g = gitCheck(() => undefined);
    git(d, "checkout", "-q", "-b", "kept-head");
    const head = commit(d, "c.txt", "c\n", "work");
    git(d, "checkout", "-q", "main");
    git(d, "merge", "-q", "--no-ff", "-m", "merge", "kept-head");
    git(d, "branch", "-q", "-D", "kept-head");
    expect(await g.branchMerged(d, "kept-head", head)).toBe(true);
    expect(await g.branchMerged(d, "kept-head", null)).toBe(false); // no head, and the merge message does not name it
    git(d, "checkout", "-q", "-b", "named");
    commit(d, "d.txt", "d\n", "more");
    git(d, "checkout", "-q", "main");
    git(d, "merge", "-q", "--no-ff", "-m", "Merge branch 'named'", "named");
    git(d, "branch", "-q", "-D", "named");
    expect(await g.branchMerged(d, "named", null)).toBe(true);
    expect(await g.branchMerged(d, "never-was", "0123456789abcdef0123456789abcdef01234567")).toBe(false);
  });
});

describe("gitCheck.cleanInBase and branch", () => {
  test("clean files the base changed since the run started pass; dirty files or an older change do not", async () => {
    const d = repo();
    const g = gitCheck(() => undefined);
    const started = Date.now() - 60_000;
    commit(d, "f.txt", "f\n", "squash-merged work");
    expect(await g.cleanInBase(d, [join(d, "f.txt")], started)).toBe(true);
    expect(await g.cleanInBase(d, [join(d, "f.txt")], Date.now() + 3_600_000)).toBe(false);
    writeFileSync(join(d, "f.txt"), "dirty\n");
    expect(await g.cleanInBase(d, [join(d, "f.txt")], started)).toBe(false);
    expect(await g.cleanInBase(d, [], started)).toBe(false);
    expect(await g.branch(d)).toBe("main");
  });

  test("a commit origin does not have yet counts; an origin/HEAD that points nowhere vouches for nothing", async () => {
    const d = repo();
    const started = Date.now() - 60_000;
    git(d, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(d, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    commit(d, "f.txt", "x\n", "f");
    expect(await gitCheck(() => undefined).allInBase(d, [join(d, "f.txt")], started)).toBe(true);
    git(d, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/gone");
    git(d, "checkout", "-q", "-b", "other");
    commit(d, "g.txt", "y\n", "g");
    expect(await gitCheck(() => undefined).allInBase(d, [join(d, "g.txt")], started)).toBe(false);
  });

  test("another commit touching fewer than half of the run's files, or made before the run ended, is no squash merge", async () => {
    const d = repo();
    const g = gitCheck(() => undefined);
    const files = ["p.ts", "q.ts", "r.ts"].map((f) => join(d, f));
    commit(d, "p.ts", "before\n", "before the run ended");
    const ended = Date.now() + 1500; // commit dates have whole seconds
    expect(await g.cleanInBase(d, files, Date.now() - 60_000)).toBe(false); // 1 of 3
    await Bun.sleep(2100);
    commit(d, "p.ts", "other\n", "someone else's change");
    expect(await g.cleanInBase(d, files, ended)).toBe(false); // 1 of 3 after the end
    commit(d, "q.ts", "squash\n", "the squash");
    expect(await g.cleanInBase(d, files, ended)).toBe(true); // 2 of 3
  });

  test("a git call over the timeout is killed: the answer is no, with one log line", async () => {
    const d = repo();
    // A slow fsmonitor hook makes `git status` hang; the check must give up at its timeout.
    writeFileSync(join(d, "slow-hook"), "#!/bin/sh\nexec sleep 5\n");
    chmodSync(join(d, "slow-hook"), 0o755);
    git(d, "config", "core.fsmonitor", join(d, "slow-hook"));
    const lines: string[] = [];
    const t0 = Date.now();
    expect(await gitCheck((l) => lines.push(l), 300).cleanInBase(d, [join(d, "a.txt")], 0)).toBe(false);
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(lines).toEqual([`tasks: git status in ${d} timed out after 300 ms`]);
  });
});
