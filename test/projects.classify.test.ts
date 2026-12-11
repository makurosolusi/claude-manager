import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyProject, isTempPath } from "../src/projects/projects.classify.ts";
import { worktreeMerged } from "../src/projects/projects.merged.ts";
import { gitChips } from "../src/server/workspace.git.ts";

// Real git repos under a temp dir only; never the owner's projects.

let root: string;
let repo: string;
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
function git(cwd: string, ...args: string[]): string {
  const p = Bun.spawnSync(["git", "-C", cwd, ...args], { env: GIT_ENV, stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${p.stderr.toString()}`);
  return p.stdout.toString();
}
const commit = (cwd: string, file: string) => { writeFileSync(join(cwd, file), file); git(cwd, "add", "."); git(cwd, "commit", "-q", "-m", file); };

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "classify-")));
  repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  commit(repo, "a.txt");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("a repo, its linked worktree (parent and branch), a temp folder and a gone folder", () => {
  const wt = join(root, "wt");
  git(repo, "worktree", "add", "-q", wt, "-b", "feat/x");
  const outside = ["/nowhere-tmp"]; // pretend the temp root is elsewhere, so the repo counts as a real project
  expect(classifyProject(repo, outside)).toEqual({ kind: "repo", parent: null, branch: "main" });
  expect(classifyProject(wt, outside)).toEqual({ kind: "worktree", parent: repo, branch: "feat/x" });
  expect(classifyProject(repo).kind).toBe("temp"); // under os.tmpdir()
  const plain = join(root, "scratch");
  mkdirSync(plain);
  expect(classifyProject(plain)).toEqual({ kind: "temp", parent: null, branch: null });
  expect(classifyProject(join(root, "gone"))).toEqual({ kind: "missing", parent: null, branch: null });
});

test("temp roots: os.tmpdir(), /tmp, /private/tmp and /private/var/folders; a lookalike name is not temp", () => {
  for (const p of [join(tmpdir(), "x"), "/tmp/x", "/private/tmp/x", "/private/var/folders/ab/cd/T/x", "/var/folders/ab/T/x"]) expect(isTempPath(p)).toBe(true);
  for (const p of ["/Users/me/code/app", "/tmpfiles/x", "/home/me/tmp"]) expect(isTempPath(p)).toBe(false);
});

test("merged: a fresh branch and a merged one are merged; one with its own commits is not; a deleted branch counts as merged", async () => {
  const fresh = join(root, "fresh");
  const work = join(root, "work");
  git(repo, "worktree", "add", "-q", fresh, "-b", "fresh");
  git(repo, "worktree", "add", "-q", work, "-b", "work");
  expect(await worktreeMerged(fresh, repo)).toBe(true);
  commit(work, "b.txt");
  expect(await worktreeMerged(work, repo)).toBe(false);
  git(repo, "merge", "-q", "--no-edit", "work");
  expect(await worktreeMerged(work, repo)).toBe(true);
  const gone = join(root, "gone-branch");
  git(repo, "worktree", "add", "-q", gone, "-b", "doomed");
  commit(gone, "c.txt");
  expect(await worktreeMerged(gone, repo)).toBe(false);
  git(repo, "update-ref", "-d", "refs/heads/doomed"); // git branch -d refuses a checked-out branch; the ref itself can vanish
  expect(await worktreeMerged(gone, repo)).toBe(true);
});

test("the git chip carries dirty and merged for a worktree, and merged null for the main checkout", async () => {
  const wt = join(root, "wt");
  git(repo, "worktree", "add", "-q", wt, "-b", "feat/y");
  commit(wt, "b.txt");
  writeFileSync(join(wt, "a.txt"), "changed"); // tracked file edited: dirty
  const chips = await gitChips([repo, wt], true);
  expect(chips.get(wt)).toMatchObject({ main: false, repo, branch: "feat/y", dirty: true, merged: false });
  expect(chips.get(repo)).toMatchObject({ main: true, merged: null });
});
