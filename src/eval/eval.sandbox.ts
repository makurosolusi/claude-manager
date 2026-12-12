import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PRESET_ROLES } from "../roles/roles.presets.ts";
import { renderRole, roleModel } from "../roles/roles.render.ts";
import type { EvalTask } from "./eval.types.ts";

/**
 * Bash a trial may run; everything else unanswered is denied in headless mode. `bun test` and the sandbox CLI only:
 * `bun -e`, `bun add` and `bun x` would run arbitrary code. No sed (`-i` and `w` write files).
 */
export const TRIAL_ALLOW = ["Bash(bun test:*)", "Bash(bun src/cli.ts:*)", "Bash(git status:*)", "Bash(git diff:*)", "Bash(git log:*)", "Bash(git show:*)", "Bash(ls:*)", "Bash(cat:*)", "Bash(grep:*)", "Bash(wc:*)", "Bash(head:*)", "Bash(tail:*)",
  // A tester runs the CLI with its own TODO_FILE / TODO_NOW: only in front of the sandbox CLI, never before another command.
  "Bash(TODO_FILE=* bun src/cli.ts *)", "Bash(TODO_NOW=* bun src/cli.ts *)", "Bash(TODO_FILE=* TODO_NOW=* bun src/cli.ts *)", "Bash(TODO_NOW=* TODO_FILE=* bun src/cli.ts *)",
  "Bash(export TODO_FILE=*)", "Bash(export TODO_NOW=*)",
  // Harmless alone; their writes are confined to the trial dir by the Claude Code sandbox (TRIAL_SANDBOX).
  "Bash(echo:*)", "Bash(cd:*)", "Bash(mkdir:*)"];
const BASE_DENY = ["Bash(curl:*)", "Bash(rm:*)", "Bash(git push:*)", "Bash(git commit:*)", "Bash(git * --output*)"];
/** Run the trial's Bash inside Claude Code's own sandbox (writes limited to the trial dir). */
export const TRIAL_SANDBOX = true;

/** The task checkers and solutions sit in the eval folder, outside the trial copy: the agent may not read them by path. */
export const trialDeny = (evalsDir: string): string[] => {
  const tasks = join(resolve(evalsDir), "tasks");
  return [...BASE_DENY, `Read(${tasks}/**)`, `Bash(*${tasks}*)`];
};
const GIT_IDENT = ["-c", "user.email=eval@claude-manager.invalid", "-c", "user.name=eval"];

export interface Trial {
  /** Temp root holding everything below; deleted after the trial. */
  root: string;
  repo: string;
  settingsFile: string;
  agentsFile: string;
  resultFile: string;
  /** The trial's own TMPDIR, so parallel trials and the checker never share /tmp state. */
  tmp: string;
}

async function git(cwd: string, args: string[]): Promise<void> {
  const p = Bun.spawn(["git", ...GIT_IDENT, ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const [err, code] = await Promise.all([new Response(p.stderr).text(), p.exited]);
  if (code !== 0) throw new Error(`git ${args[0]} failed (${code}): ${err.trim().slice(0, 300)}`);
}

/** The built-in roles as a `--agents` JSON object, rendered from the working tree so the eval measures this branch's prompts. */
export function renderAgents(): Record<string, object> {
  const out: Record<string, object> = {};
  for (const r of PRESET_ROLES) {
    const body = renderRole(r, PRESET_ROLES).split("\n---\n").slice(1).join("\n---\n").replace(/^\n/, "");
    out[r.name] = { description: r.description, prompt: body, model: roleModel(r), ...(r.tools ? { tools: r.tools } : {}), ...(r.disallowedTools ? { disallowedTools: r.disallowedTools } : {}) };
  }
  return out;
}

/** A fresh sandbox copy: git init, base commit, then the task's setup.patch applied and left uncommitted. */
export async function prepareTrial(evalsDir: string, task: EvalTask): Promise<Trial> {
  const root = mkdtempSync(join(tmpdir(), "cm-eval-"));
  try {
    const repo = join(root, "repo");
    cpSync(join(resolve(evalsDir), "sandbox"), repo, { recursive: true });
    await git(repo, ["init", "-q"]);
    await git(repo, ["add", "-A"]);
    await git(repo, ["commit", "-qm", "base"]);
    // `git apply` exits 128 on an empty patch; a task with nothing to set up has one.
    if (readFileSync(join(task.dir, "setup.patch"), "utf8").trim()) await git(repo, ["apply", join(task.dir, "setup.patch")]);
    const tmp = join(root, "tmp");
    mkdirSync(tmp);
    const settingsFile = join(root, "settings.json");
    const agentsFile = join(root, "agents.json");
    writeFileSync(settingsFile, JSON.stringify({ permissions: { allow: TRIAL_ALLOW, deny: trialDeny(evalsDir) }, sandbox: { enabled: TRIAL_SANDBOX } }));
    writeFileSync(agentsFile, JSON.stringify(renderAgents()));
    return { root, repo, settingsFile, agentsFile, resultFile: join(root, "result.txt"), tmp };
  } catch (err) {
    rmSync(root, { recursive: true, force: true }); // the caller never gets the handle, so it cannot clean up
    throw new Error(`prepare trial ${task.id}: ${(err as Error).message}`);
  }
}
