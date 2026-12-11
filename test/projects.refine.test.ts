import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectRow } from "../src/server/dashboard.types.ts";
import { withProjectPaths } from "../src/server/project.env.ts";
import { foldWorktrees } from "../src/web/lib/projects.view.ts";

// The Projects page's rows classified from disk: real git worktrees outside .claude/worktrees, and folders that are gone.

let root: string;
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (cwd: string, ...a: string[]) => expect(Bun.spawnSync(["git", "-C", cwd, ...a], { env: GIT_ENV, stdout: "pipe", stderr: "pipe" }).exitCode).toBe(0);
const usage = { hidden: false, sessions: 1, last_ts: null, requests: 1, input: 1, output: 1, cache_read: 0, cache_write: 0, cost_usd: 1, unpriced: 0 };
const rows = (...paths: string[]) => withProjectPaths({ items: paths.map((project) => ({ project, ...usage })), page: 1, pageSize: 50, total: paths.length }).items as ProjectRow[];

beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), "refine-"))); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("a git worktree anywhere is a worktree of its real repo; a gone folder is missing; an unknown key is left alone", () => {
  const repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "a"), "a");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "i");
  const wt = join(root, "task-ag-1"); // no ".claude/worktrees" in the path: the old path-only check missed these
  git(repo, "worktree", "add", "-q", wt, "-b", "b");
  const [r, w, gone, unknown] = rows(repo, wt, join(root, "gone"), "(unknown)");
  expect(r!.kind).not.toBe("worktree");
  expect(w).toMatchObject({ kind: "worktree", repo });
  expect(gone!.kind).toBe("missing");
  expect(unknown!.kind).not.toBe("missing");
});

test("a worktree of a repo with no row of its own folds under a made-up parent on the page", () => {
  const repo = join(root, "unopened");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "commit", "-q", "--allow-empty", "-m", "i");
  const wt = join(root, "wt");
  git(repo, "worktree", "add", "-q", wt, "-b", "b");
  const cards = foldWorktrees(rows(wt));
  expect(cards).toHaveLength(1);
  expect(cards[0]!.row).toMatchObject({ synthetic: true, name: "unopened" });
  expect(cards[0]!.worktrees.map((x) => x.project)).toEqual([wt]);
});
