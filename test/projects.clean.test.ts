import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, symlinkSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanProjectWorktrees, cleanSummary, WORKTREE_IDLE_MS } from "../src/projects/projects.clean.ts";
import { reposOf } from "../src/projects/projects.clean.run.ts";

// Temp repos only; cleanup is always handed an explicit repo list, never the owner's project list.

let root: string;
let repo: string;
const OLD = Date.now() + WORKTREE_IDLE_MS + 86_400_000; // "now" four days ahead: every folder looks idle for 4 days
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
function git(cwd: string, ...args: string[]): string {
  const p = Bun.spawnSync(["git", "-C", cwd, ...args], { env: GIT_ENV, stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${p.stderr.toString()}`);
  return p.stdout.toString();
}
const commit = (cwd: string, file: string) => { writeFileSync(join(cwd, file), file); git(cwd, "add", "."); git(cwd, "commit", "-q", "-m", file); };
const addWt = (name: string, dir = root) => { const p = join(dir, name); git(repo, "worktree", "add", "-q", p, "-b", name); return p; };
const branches = () => git(repo, "branch", "--format=%(refname:short)").split("\n").filter(Boolean);
const run = (over: Partial<Parameters<typeof cleanProjectWorktrees>[0]> = {}) => cleanProjectWorktrees({ repos: [repo], now: OLD, log: () => {}, ...over });

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "pclean-")));
  repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  commit(repo, "a.txt");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("a clean, merged, idle worktree goes with its merged branch; the log names both", async () => {
  const wt = addWt("done");
  const lines: string[] = [];
  const r = await run({ log: (l) => lines.push(l) });
  expect(r.removed).toEqual([wt]);
  expect(r.branches).toEqual(["done"]);
  expect(existsSync(wt)).toBe(false);
  expect(branches()).toEqual(["main"]);
  expect(lines.join("\n")).toContain(`removed worktree ${wt}`);
  expect(cleanSummary(r)).toBe("Cleaned 1 worktree");
});

test("dirty, unmerged, young, locked and Claude Code's own worktrees are never touched", async () => {
  const dirty = addWt("dirty");
  writeFileSync(join(dirty, "new.txt"), "wip"); // untracked is enough
  const edited = addWt("edited");
  writeFileSync(join(edited, "a.txt"), "changed");
  const unmerged = addWt("unmerged");
  commit(unmerged, "b.txt");
  const locked = addWt("locked");
  git(repo, "worktree", "lock", locked);
  mkdirSync(join(repo, ".claude", "worktrees"), { recursive: true });
  const own = addWt("agent-1", join(repo, ".claude", "worktrees"));
  const r = await run();
  expect(r.removed).toEqual([]);
  for (const p of [dirty, edited, unmerged, locked, own]) expect(existsSync(p)).toBe(true);
  expect(readFileSync(join(dirty, "new.txt"), "utf8")).toBe("wip");
  expect(branches()).toEqual(expect.arrayContaining(["dirty", "edited", "unmerged", "locked", "agent-1"]));
  const young = addWt("young");
  expect((await run({ now: Date.now() })).removed).toEqual([]); // idle under 3 days
  expect(existsSync(young)).toBe(true);
});

test("a recent chat in the folder counts as activity", async () => {
  const wt = addWt("chatty");
  expect((await run({ lastActive: () => OLD - 60_000 })).removed).toEqual([]);
  expect(existsSync(wt)).toBe(true);
});

test("dry run reports and changes nothing", async () => {
  const wt = addWt("done");
  const r = await run({ dryRun: true });
  expect(r.removed).toEqual([wt]);
  expect(r.branches).toEqual([]);
  expect(existsSync(wt)).toBe(true);
  expect(branches()).toContain("done");
  expect(cleanSummary(r)).toBe("Would clean 1 worktree");
});

test("a worktree whose folder is gone is pruned from git's records; dry run only counts it", async () => {
  const wt = addWt("vanished");
  rmSync(wt, { recursive: true });
  const dry = await run({ dryRun: true });
  expect(dry.pruned).toBe(1);
  expect(git(repo, "worktree", "list")).toContain("vanished");
  const r = await run();
  expect(r.pruned).toBe(1);
  expect(git(repo, "worktree", "list")).not.toContain("vanished");
  expect(branches()).toContain("vanished"); // pruning keeps the branch: its commits are not ours to drop
});

test("never forces: the cleanup source has no --force and no branch -D", () => {
  const src = readFileSync(join(import.meta.dir, "../src/projects/projects.clean.ts"), "utf8");
  expect(src).not.toMatch(/"--force"|"-D"|"-f"/);
});

test("reposOf maps folders to their main checkouts: a repo, a worktree of it and a plain folder", () => {
  const wt = addWt("w");
  const plain = join(root, "plain");
  mkdirSync(plain);
  expect(reposOf([repo, wt, plain, join(root, "gone")])).toEqual([repo]);
});

test("a worktree that is the cwd of a live process is kept (real lsof scan)", async () => {
  const wt = addWt("busy");
  const p = Bun.spawn(["sleep", "30"], { cwd: join(wt), stdout: "ignore", stderr: "ignore" });
  try {
    const lines: string[] = [];
    const r = await run({ log: (l) => lines.push(l) });
    expect(r.removed).toEqual([]);
    expect(existsSync(wt)).toBe(true);
    expect(lines.join("\n")).toContain("a running process works in it");
  } finally {
    p.kill();
    await p.exited;
  }
  expect((await run()).removed).toEqual([wt]); // same worktree goes once nothing runs in it
});

test("when the process scan fails nothing is removed", async () => {
  const wt = addWt("unknown");
  const r = await run({ liveCwds: async () => { throw new Error("boom"); } });
  expect(r.removed).toEqual([]);
  expect(existsSync(wt)).toBe(true);
});

test("a chat recorded under a symlinked path counts as activity", async () => {
  const wt = addWt("linked");
  const link = join(root, "link");
  symlinkSync(wt, link);
  const chats = new Map([[realpathSync(link), OLD - 60_000]]);
  const { realpathSync: rp } = await import("node:fs");
  expect((await run({ lastActive: (p) => chats.get(rp(p)) ?? null })).removed).toEqual([]);
  expect(existsSync(wt)).toBe(true);
});

test("only prunable records are pruned: a worktree on a missing (unmounted) path is left alone", async () => {
  const wt = addWt("unmounted");
  git(repo, "worktree", "lock", wt); // git never marks a locked worktree prunable
  rmSync(wt, { recursive: true });
  const r = await run();
  expect(r.pruned).toBe(0);
  expect(git(repo, "worktree", "list")).toContain("unmounted");
});

test("a branch with a stash keeps its worktree, and the log says why", async () => {
  const wt = addWt("stashy");
  writeFileSync(join(wt, "a.txt"), "changed");
  git(wt, "stash");
  const lines: string[] = [];
  const r = await run({ log: (l) => lines.push(l) });
  expect(r.removed).toEqual([]);
  expect(lines.join("\n")).toContain("has a stash");
});

test("a detached HEAD worktree is removed without touching any branch; a default branch named trunk works", async () => {
  git(repo, "branch", "-m", "main", "trunk");
  const wt = addWt("det");
  git(wt, "checkout", "-q", "--detach");
  const r = await run();
  expect(r.removed).toEqual([wt]);
  expect(r.branches).toEqual([]);
  expect(branches()).toEqual(expect.arrayContaining(["trunk", "det"]));
});

test("repo-level failures go through the log, not the console", async () => {
  const lines: string[] = [];
  await run({ repos: [join(root, "not-a-repo")], log: (l) => lines.push(l) });
  expect(lines.join("\n")).toContain("not-a-repo skipped");
});
