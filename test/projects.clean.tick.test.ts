import { expect, test } from "bun:test";
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addOpenedFolder } from "../src/claude/projects.opened.ts";
import { cleanProjectsTick } from "../src/projects/projects.clean.run.ts";
import { readDecisions } from "../src/policy/decisions.log.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (cwd: string, ...a: string[]) => expect(Bun.spawnSync(["git", "-C", cwd, ...a], { env: GIT_ENV, stdout: "pipe", stderr: "pipe" }).exitCode).toBe(0);

test("the daily job runs with autopilot off too, removes an old merged worktree and logs the line", async () => {
  mkdirSync(process.env.CLAUDE_MANAGER_HOME!, { recursive: true });
  writeFileSync(join(process.env.CLAUDE_MANAGER_HOME!, "config.json"), '{"autopilot": false}');
  const repo = join(ctx.home, "proj");
  const wt = join(ctx.home, "proj-old");
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "commit", "-q", "--allow-empty", "-m", "i");
  git(repo, "worktree", "add", "-q", wt, "-b", "old");
  const t = new Date(Date.now() - 5 * 86_400_000);
  for (const p of [wt, join(repo, ".git", "worktrees", "proj-old", "HEAD"), join(repo, ".git", "worktrees", "proj-old", "index")]) if (existsSync(p)) utimesSync(p, t, t);
  addOpenedFolder(repo);
  const lines: string[] = [];
  await cleanProjectsTick((l) => lines.push(l));
  expect(existsSync(wt)).toBe(false);
  expect(lines.join("\n")).toContain("removed worktree");
  expect(readDecisions().items.some((d) => d.worker === "autopilot" && d.reason.includes("Cleaned 1 worktree"))).toBe(true);
});
