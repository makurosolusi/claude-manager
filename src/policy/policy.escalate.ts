import { MAIN_ROW } from "./policy.presets.ts";
import type { Capability, PolicyResult, PolicySnapshot } from "./policy.types.ts";

/** What a worker needs the owner for, per capability; used in the escalation reason. */
const CAP_NEED: Record<Capability, string> = {
  read: "reading files", edit: "editing files", test: "running tests", shell: "shell commands", web: "web access",
  agents: "spawning agents", git: "git history changes", push: "push", mcp: "MCP tools",
};

/** Why `owner-check-uncertain` fired: a category of shell text, never the text itself. */
export const UNCERTAIN_CAUSE =
  "the command contains `$`, a backtick, `eval`, a `{a,b}` list or a glob, which could hide a push or a secret read";
const HOST_CONTROL_MARK = "controls the claude-manager host/policy";
const REASON_PREFIX = "claude-manager policy: ";
const TAIL = "Stop and report to the manager what you need and why; the manager asks the owner (the manager can file `request_policy_change`).";

/** The original rule's cause plus one concrete fix, from rule, row and capability only. */
function cause({ rule, row, cap, reason }: PolicyResult): string {
  const need = cap ? CAP_NEED[cap] : "this tool";
  // Host control rides owner-only:push; keep eval's own reason (minus its prefix) instead of the generic push text.
  if (rule === "owner-only:push" && reason.includes(HOST_CONTROL_MARK)) {
    return `${reason.replace(REASON_PREFIX, "")} Finish the rest of your task without this step.`;
  }
  if (rule === "owner-check-uncertain") {
    return `${UNCERTAIN_CAUSE}, so it is never auto-allowed. Run plain single commands, or put the logic in a script file inside the project.`;
  }
  if (rule === "outside-project") {
    return "this path is outside the project (or goes through `..`, .git, .claude or .envrc). Write inside the project instead (e.g. a gitignored dist/ folder).";
  }
  if (rule === "owner-only:push") {
    return "push, publish, deploy, release and rm -r are owner-only actions and must go through the manager. Finish the rest of your task without this step.";
  }
  if (rule === "compound-shell") {
    return `the command uses ;, &, |, <, >, $, backticks or parentheses, so it counts as shell, and ${row} needs the owner for shell commands. Run plain single commands.`;
  }
  if (rule === "shadowed") return `this agent's file is shadowed by an unmanaged copy, so it runs as the "${row}" row, which needs the owner for ${need}.`;
  return `${row} needs the owner for ${need}.`;
}

/**
 * Whether a worker outcome would reach the owner: every `ask`, and every `default` (Claude Code's own prompt) except
 * `read` (in-project reads don't prompt; blocking them would cripple built-in agents) and `cap === null`.
 * Limit: a tool the policy doesn't model (no capability) keeps the normal flow, so it can still prompt the owner.
 */
const reachesOwner = ({ decision, cap }: PolicyResult): boolean =>
  decision === "ask" || (decision === "default" && cap !== null && cap !== "read");

/**
 * v0.4.1 escalation step: with `snapshot.escalate`, a worker row's outcome that would prompt the owner becomes `deny`
 * telling it to report to the manager, so only the manager talks to the owner. Never applies to `main` (no `agent_id`:
 * the manager or the owner) and never produces `allow`. The reason names the rule's cause and a fix; it never echoes the input.
 */
export function escalate(result: PolicyResult, snapshot: PolicySnapshot): PolicyResult {
  if (!snapshot.escalate || result.row === MAIN_ROW || !reachesOwner(result)) return result;
  return { ...result, decision: "deny", rule: `escalated:${result.rule}`, reason: `claude-manager policy: ${cause(result)} ${TAIL}` };
}
