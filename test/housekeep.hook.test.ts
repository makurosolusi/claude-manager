import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { maybeHousekeep } from "../src/commands/hook.lifecycle.ts";
import { cleanWorktrees } from "../src/machine/housekeep.worktrees.ts";
import { housekeepDue, housekeepStampPath } from "../src/machine/housekeep.stamp.ts";

const DAY = 86_400_000;
let root: string;
const saved = process.env.CLAUDE_MANAGER_HOME;
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
function git(cwd: string, ...args: string[]): void {
  const p = Bun.spawnSync(["git", "-C", cwd, ...args], { env: GIT_ENV, stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${p.stderr.toString()}`);
}
const age = (path: string, days: number) => { const t = new Date(Date.now() - days * DAY); utimesSync(path, t, t); };

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "housekeep-hook-")));
  process.env.CLAUDE_MANAGER_HOME = join(root, "cm");
  mkdirSync(process.env.CLAUDE_MANAGER_HOME, { recursive: true });
});
afterEach(() => {
  if (saved === undefined) delete process.env.CLAUDE_MANAGER_HOME; else process.env.CLAUDE_MANAGER_HOME = saved;
  rmSync(root, { recursive: true, force: true });
});

test("hook spawns only when stale, stamping first so a second session starting together does not spawn", async () => {
  let spawned = 0;
  const spawn = () => void spawned++;
  const on = async () => true;
  expect(await maybeHousekeep(housekeepDue, spawn, on)).toBe(true); // no stamp yet
  expect(housekeepDue()).toBe(false); // stamped by the parent before the child ran
  expect(await maybeHousekeep(housekeepDue, spawn, on)).toBe(false);
  age(housekeepStampPath(), 2);
  expect(await maybeHousekeep(housekeepDue, spawn, on)).toBe(true);
  expect(spawned).toBe(2);
  expect(await maybeHousekeep(() => true, () => { throw new Error("no binary"); }, on)).toBe(false); // a failed spawn never fails the hook
});

test("hook does not spawn while autopilot is off (real config check), but stamps", async () => {
  writeFileSync(join(process.env.CLAUDE_MANAGER_HOME!, "config.json"), '{"autopilot": false}');
  let spawned = 0;
  expect(await maybeHousekeep(housekeepDue, () => void spawned++)).toBe(false);
  expect(spawned).toBe(0);
  expect(housekeepDue()).toBe(false);
  rmSync(join(process.env.CLAUDE_MANAGER_HOME!, "config.json"));
  age(housekeepStampPath(), 2);
  expect(await maybeHousekeep(housekeepDue, () => void spawned++)).toBe(true);
});

test("a worktree holding ignored files (.env) is kept; ignored node_modules alone does not block removal", () => {
  const repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, ".gitignore"), ".env\nnode_modules/\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "init");
  const make = (name: string) => {
    const wt = join(repo, ".claude", "worktrees", name);
    git(repo, "worktree", "add", "-q", wt, "-b", name);
    return wt;
  };
  const ageAll = (name: string, wt: string) => { for (const p of [wt, join(repo, ".git", "worktrees", name, "HEAD"), join(repo, ".git", "worktrees", name, "index")]) if (existsSync(p)) age(p, 5); };
  const env = make("agent-env");
  writeFileSync(join(env, ".env"), "SECRET=1");
  const mods = make("agent-mods");
  mkdirSync(join(mods, "node_modules", "x"), { recursive: true });
  writeFileSync(join(mods, "node_modules", "x", "i.js"), "1");
  ageAll("agent-env", env);
  ageAll("agent-mods", mods);
  const dry = cleanWorktrees([repo], Date.now(), true);
  expect(dry.removed).toBe(1);
  const r = cleanWorktrees([repo], Date.now(), false);
  expect(r).toMatchObject({ removed: 1, kept: 1, keptIgnored: 1 });
  expect(existsSync(join(env, ".env"))).toBe(true);
  expect(existsSync(mods)).toBe(false);
});
