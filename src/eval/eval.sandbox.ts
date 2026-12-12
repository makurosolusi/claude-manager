import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PRESET_ROLES } from "../roles/roles.presets.ts";
import { renderRole, roleModel } from "../roles/roles.render.ts";
import type { EvalTask } from "./eval.types.ts";

/** Bash a trial may run; everything else unanswered is denied in headless mode. */
export const TRIAL_ALLOW = ["Bash(bun test:*)", "Bash(bun:*)", "Bash(git status:*)", "Bash(git diff:*)", "Bash(git log:*)", "Bash(git show:*)", "Bash(ls:*)", "Bash(cat:*)", "Bash(grep:*)", "Bash(wc:*)", "Bash(sed -n:*)", "Bash(head:*)", "Bash(tail:*)"];
export const TRIAL_DENY = ["Bash(curl:*)", "Bash(rm:*)", "Bash(git push:*)", "Bash(git commit:*)"];
const GIT_IDENT = ["-c", "user.email=eval@claude-manager.invalid", "-c", "user.name=eval"];

export interface Trial {
  /** Temp root holding everything below; deleted after the trial. */
  root: string;
  repo: string;
  settingsFile: string;
  agentsFile: string;
  resultFile: string;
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
    const settingsFile = join(root, "settings.json");
    const agentsFile = join(root, "agents.json");
    writeFileSync(settingsFile, JSON.stringify({ permissions: { allow: TRIAL_ALLOW, deny: TRIAL_DENY }, sandbox: { enabled: false } }));
    writeFileSync(agentsFile, JSON.stringify(renderAgents()));
    return { root, repo, settingsFile, agentsFile, resultFile: join(root, "result.txt") };
  } catch (err) {
    rmSync(root, { recursive: true, force: true }); // the caller never gets the handle, so it cannot clean up
    throw new Error(`prepare trial ${task.id}: ${(err as Error).message}`);
  }
}
