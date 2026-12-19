import type { HookInput, PolicyResult } from "./policy.types.ts";

// claude-manager's own MCP tools (`mcp__cm__*`) and the test-scope rule for briefs, for `decide`. Hook fast path: no imports.

export const BRIEF_SCOPE_RULE = "test:brief-scope";
export const BRIEF_SCOPE_REASON = "claude-manager: a testing brief needs its scope (owner rule). " +
  "Add `Scope: <features/pages under test>`; tests cover only the changed feature or the bug.";
/** The tester role, also under a plugin prefix (`plugin:tester`). */
const TESTER_RE = /(?:^|[:/])tester$/i;
/** A brief that asks for QC, end-to-end or visual testing. */
const TESTING_RE = /\b(?:QC|E2E)\b|\bend-to-end\b|\bvisual(?:ly)?[ -](?:test|check|QA|regression|review)/i;
/** A `Scope:` line with something after it (a list bullet or bold marks in front are fine). */
const SCOPE_LINE_RE = /^[ \t]*(?:[-*][ \t]+)?\**Scope\**[ \t]*:\**[ \t]*\S/im;

export const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** claude-manager's own MCP tools (grant_worker, request_policy_change, …). */
const CM_TOOL_PREFIX = "mcp__cm__";

export const isCmTool = (tool: string) => tool.startsWith(CM_TOOL_PREFIX);

/** True when the call runs in the host's own manager child (CLAUDE_MANAGER_HOST_SESSION equals the hook's session_id). */
export function inHostManager(input: HookInput, hostSession: string | undefined): boolean {
  const sid = input.session_id;
  return typeof sid === "string" && sid !== "" && hostSession === sid;
}

/** The deny for an Agent/Task launch of a tester, or of a brief asking for QC/E2E/visual testing, with no `Scope:` line; else null. */
export function briefScopeDeny(input: HookInput, row: string): PolicyResult | null {
  if (input.tool_name !== "Agent" && input.tool_name !== "Task") return null;
  const ti = (input.tool_input && typeof input.tool_input === "object" ? input.tool_input : {}) as { prompt?: unknown; subagent_type?: unknown };
  const brief = typeof ti.prompt === "string" ? ti.prompt : "";
  const tester = typeof ti.subagent_type === "string" && TESTER_RE.test(ti.subagent_type);
  if ((!tester && !TESTING_RE.test(brief)) || SCOPE_LINE_RE.test(brief)) return null;
  return { decision: "deny", row, cap: "agents", rule: BRIEF_SCOPE_RULE, reason: BRIEF_SCOPE_REASON };
}
