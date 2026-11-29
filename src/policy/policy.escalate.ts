import { NO_GRANT_ROWS } from "./policy.grants.ts";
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
const REMOTE_CHANGED_MARK = "the remote URL changed since your order"; // policy.orders.ts REMOTE_CHANGED_REASON
const REASON_PREFIX = "claude-manager policy: ";
const TAIL = "Stop and report to the manager what you need and why; the manager asks the owner (the manager can file `request_policy_change`).";
/** bypassPermissions: the owner handed responsibility to the manager, so no escalation text mentions the owner. */
const BYPASS_TAIL = "Stop and report to the manager what you need and why; the manager decides.";

/** What `decide` knows besides the result: bypass mode, the manager's grant scope now, the worker's agent type. */
export interface EscalateCtx {
  bypass: boolean;
  scope: Capability[];
  agentType: string;
  /** The project/protected-path check applies to this call: a grant of the cell can't clear it. */
  pathFloor?: boolean;
}
const NO_CTX: EscalateCtx = { bypass: false, scope: [], agentType: "" };

/**
 * A manager grant could lift this outcome: a plain cell of a worker row, with the capability in the manager's scope; in
 * bypass also a non-host-control owner-only action. Floors, compound shell, outside-project, uncertain text and shadowed
 * agents never are.
 */
function grantable({ rule, row, cap, reason }: PolicyResult, ctx: EscalateCtx): boolean {
  if (!cap || NO_GRANT_ROWS.includes(row) || !ctx.scope.includes(cap) || ctx.pathFloor) return false;
  if (rule === "owner-only:push") return ctx.bypass && !reason.includes(HOST_CONTROL_MARK);
  return rule === `role:${row}.${cap}`;
}

const isHostControl = ({ rule, reason }: PolicyResult) => rule === "owner-only:push" && reason.includes(HOST_CONTROL_MARK);

/** Bypass-mode cause: the owner-directed parts of `cause` rewritten so the text points at the manager only. */
function bypassCause(result: PolicyResult): string {
  if (result.rule === "owner-only:push" && result.reason.includes(HOST_CONTROL_MARK)) {
    return "this command controls the claude-manager host/policy; workers never run it. Finish the rest of your task without this step.";
  }
  if (result.rule === "owner-only:push") {
    return "push, publish, deploy, release and rm -r need a grant from the manager. Finish the rest of your task without this step.";
  }
  return cause(result).replaceAll("needs the owner for", "needs approval for");
}

/** The original rule's cause plus one concrete fix, from rule, row and capability only. */
function cause({ rule, row, cap, reason }: PolicyResult): string {
  const need = cap ? CAP_NEED[cap] : "this tool";
  // Host control and a changed order remote ride owner-only:push; keep eval's own reason (minus its prefix).
  if (rule === "owner-only:push" && (reason.includes(HOST_CONTROL_MARK) || reason.includes(REMOTE_CHANGED_MARK))) {
    return `${reason.replace(REASON_PREFIX, "")} Finish the rest of your task without this step.`;
  }
  if (rule === "owner-check-uncertain") {
    return `${UNCERTAIN_CAUSE}, so it is never auto-allowed. Run plain single commands, or put the logic in a script file inside the project.`;
  }
  if (rule === "outside-project" || rule === "bypass:outside-project") {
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
 * telling it to report to the manager, so only the manager talks to the owner. In bypass every worker `ask` escalates
 * too (nothing reaches the owner), and a worker's host control always does (workers never control the host). Never
 * applies to `main` (no `agent_id`: the manager or the owner) and never produces `allow`. A grantable outcome names the
 * `grant_worker` call; the reason never echoes the input (agentType is a checked name).
 */
export function escalate(result: PolicyResult, snapshot: PolicySnapshot, ctx: EscalateCtx = NO_CTX): PolicyResult {
  const on = snapshot.escalate || (ctx.bypass && result.decision === "ask") || isHostControl(result);
  if (!on || result.row === MAIN_ROW || !reachesOwner(result)) return result;
  let reason: string;
  if (grantable(result, ctx)) {
    const who = ctx.agentType || result.row;
    reason = `claude-manager policy: ${who} needs approval for ${result.cap}. Stop and report what you need to your manager; ` +
      `the manager can grant it with grant_worker agentType=${who} caps=[${result.cap}]${ctx.bypass ? "" : " (no owner needed)"}.`;
  } else if (ctx.pathFloor && result.rule.startsWith("role:")) {
    reason = `claude-manager policy: this path is outside the project or protected (.git, .claude, .envrc), which is outside what a grant can open; report it to your manager.`;
  } else {
    reason = `claude-manager policy: ${ctx.bypass ? bypassCause(result) : cause(result)} ${ctx.bypass ? BYPASS_TAIL : TAIL}`;
  }
  return { ...result, decision: "deny", rule: `escalated:${result.rule}`, reason };
}
