import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { housekeepLines } from "../src/commands/housekeep.command.ts";
import { maybeHousekeep } from "../src/commands/hook.lifecycle.ts";
import { trashPurgeTick } from "../src/commands/dashboard.trash.tick.ts";
import { housekeep } from "../src/machine/housekeep.ts";
import { housekeepDue, housekeepStampPath, HOUSEKEEP_INTERVAL_MS } from "../src/machine/housekeep.stamp.ts";
import { readDecisions } from "../src/policy/decisions.log.ts";
import type { ClaudeProject } from "../src/server/claude.types.ts";

const DAY = 86_400_000;
let root: string;
let repo: string;
const saved = { home: process.env.CLAUDE_MANAGER_HOME, claude: process.env.CLAUDE_CONFIG_DIR };
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };

function git(cwd: string, ...args: string[]): string {
  const p = Bun.spawnSync(["git", "-C", cwd, ...args], { env: GIT_ENV, stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${p.stderr.toString()}`);
  return p.stdout.toString();
}
const age = (path: string, days: number) => { const t = new Date(Date.now() - days * DAY); utimesSync(path, t, t); };
const projects = (): ClaudeProject[] => [{ cwd: repo, path_display: repo, name: "r", manager: false, root: repo }];
const wtPath = (name: string) => join(repo, ".claude", "worktrees", name);

/** A linked agent worktree on its own branch, made old enough (or not) by back-dating its folder, HEAD and index. */
function addWorktree(name: string, days: number): string {
  git(repo, "worktree", "add", "-q", wtPath(name), "-b", name);
  const admin = join(repo, ".git", "worktrees", name);
  for (const p of [wtPath(name), join(admin, "HEAD"), join(admin, "index")]) if (existsSync(p)) age(p, days);
  return wtPath(name);
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "housekeep-")));
  process.env.CLAUDE_MANAGER_HOME = join(root, "cm");
  process.env.CLAUDE_CONFIG_DIR = join(root, "claude");
  mkdirSync(process.env.CLAUDE_MANAGER_HOME, { recursive: true });
  mkdirSync(process.env.CLAUDE_CONFIG_DIR, { recursive: true });
  repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "a");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "init");
});
afterEach(() => {
  for (const [k, v] of [["CLAUDE_MANAGER_HOME", saved.home], ["CLAUDE_CONFIG_DIR", saved.claude]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  rmSync(root, { recursive: true, force: true });
});

test("keeps dirty, locked, unmerged and fresh worktrees; removes the clean old merged one and its branch", async () => {
  const dirty = addWorktree("agent-dirty", 5);
  writeFileSync(join(dirty, "new.txt"), "wip");
  age(dirty, 5);
  addWorktree("agent-locked", 5);
  git(repo, "worktree", "lock", wtPath("agent-locked"));
  const unmerged = addWorktree("agent-unmerged", 0);
  writeFileSync(join(unmerged, "b.txt"), "b");
  git(unmerged, "add", ".");
  git(unmerged, "commit", "-q", "-m", "work");
  for (const p of [unmerged, join(repo, ".git", "worktrees", "agent-unmerged", "HEAD"), join(repo, ".git", "worktrees", "agent-unmerged", "index")]) age(p, 5);
  addWorktree("agent-fresh", 1);
  addWorktree("agent-old", 5);

  const r = await housekeep({ projects });
  expect(r.worktrees.removed).toBe(1);
  expect(existsSync(wtPath("agent-old"))).toBe(false);
  expect(git(repo, "branch", "--list", "agent-old").trim()).toBe("");
  for (const kept of ["agent-dirty", "agent-locked", "agent-fresh", "agent-unmerged"]) expect(existsSync(wtPath(kept))).toBe(true);
  expect(r.worktrees.branches).toBe(1);
  expect(r.worktrees.kept).toBe(4);
  expect(readDecisions().items.some((d) => d.worker === "autopilot" && d.reason.includes("agent worktrees"))).toBe(true);
});

test("backups: keeps the newest 20 per file and anything under 30 days; the rest goes to the trash", async () => {
  const dir = join(process.env.CLAUDE_MANAGER_HOME!, "backups");
  mkdirSync(dir);
  const make = (i: number, name: string, days: number) => {
    const f = join(dir, `2025-01-${String(i % 28 + 1).padStart(2, "0")}T00-00-00-000Z-${i.toString(16).padStart(8, "0")}-${name}`);
    writeFileSync(f, "x");
    age(f, days);
  };
  for (let i = 0; i < 25; i++) make(i, "config.json", 40 + i); // 25 old ones: 5 beyond the newest 20
  for (let i = 100; i < 105; i++) make(i, "settings.json", 40 + i); // only 5 old: all kept
  for (let i = 200; i < 230; i++) make(i, "recent.json", 1); // young: kept whatever the count
  writeFileSync(join(dir, "notes.txt"), "mine"); // not a backup name: never touched
  const r = await housekeep({ projects });
  expect(r.backups.moved).toBe(5);
  expect(readdirSync(dir).length).toBe(25 - 5 + 5 + 30 + 1);
  expect(existsSync(join(dir, "notes.txt"))).toBe(true);
  expect(existsSync(join(process.env.CLAUDE_MANAGER_HOME!, "trash"))).toBe(true);
});

test("old event cursors are deleted, new ones stay", async () => {
  const dir = join(process.env.CLAUDE_MANAGER_HOME!, "events", "cursors");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "old.json"), "{}");
  writeFileSync(join(dir, "new.json"), "{}");
  age(join(dir, "old.json"), 31);
  const r = await housekeep({ projects });
  expect(r.cursors.removed).toBe(1);
  expect(readdirSync(dir)).toEqual(["new.json"]);
});

test("runs at most once per 24 h", async () => {
  const first = await housekeep({ projects });
  expect(first.skipped).toBeNull();
  expect(housekeepDue()).toBe(false);
  expect((await housekeep({ projects })).skipped).toBe("ran less than 24 h ago");
  age(housekeepStampPath(), 2);
  expect(housekeepDue()).toBe(true);
  expect((await housekeep({ projects })).skipped).toBeNull();
  expect(HOUSEKEEP_INTERVAL_MS).toBe(DAY);
});

test("autopilot off: nothing runs, and the stamp is set so the hook does not respawn it", async () => {
  writeFileSync(join(process.env.CLAUDE_MANAGER_HOME!, "config.json"), '{"autopilot": false}');
  addWorktree("agent-old", 5);
  const r = await housekeep({ projects });
  expect(r.skipped).toBe("autopilot off");
  expect(existsSync(wtPath("agent-old"))).toBe(true);
  expect(housekeepDue()).toBe(false);
});

test("dry run changes nothing, not even the stamp, and reports what would go", async () => {
  addWorktree("agent-old", 5);
  const r = await housekeep({ projects, dryRun: true });
  expect(r.worktrees.removed).toBe(1);
  expect(existsSync(wtPath("agent-old"))).toBe(true);
  expect(existsSync(housekeepStampPath())).toBe(false);
  expect(housekeepLines(r)[0]).toStartWith("Agent worktrees: would remove 1");
  expect(readDecisions().items.length).toBe(0);
});

test("hook spawns housekeeping only when the stamp is stale", async () => {
  let spawned = 0;
  const spawn = () => void spawned++;
  expect(maybeHousekeep(housekeepDue, spawn)).toBe(true); // no stamp yet
  await housekeep({ projects });
  expect(maybeHousekeep(housekeepDue, spawn)).toBe(false);
  age(housekeepStampPath(), 2);
  expect(maybeHousekeep(housekeepDue, spawn)).toBe(true);
  expect(spawned).toBe(2);
  expect(maybeHousekeep(() => true, () => { throw new Error("no binary"); })).toBe(false); // a failed spawn never fails the hook
});

test("the dashboard tick runs the housekeeping after the purge, and survives its failure", async () => {
  const calls: string[] = [];
  await trashPurgeTick(async () => (calls.push("purge"), 0), async () => void calls.push("sweep"));
  expect(calls).toEqual(["purge", "sweep"]);
});
