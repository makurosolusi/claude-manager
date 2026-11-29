import type { HookInput } from "./policy.types.ts";

// claude-manager's own MCP tools (`mcp__cm__*`) for `decide`. Hook fast path: no imports.

export const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** claude-manager's own MCP tools (grant_worker, request_policy_change, …). */
const CM_TOOL_PREFIX = "mcp__cm__";

export const isCmTool = (tool: string) => tool.startsWith(CM_TOOL_PREFIX);

/** True when the call runs in the host's own manager child (CLAUDE_MANAGER_HOST_SESSION equals the hook's session_id). */
export function inHostManager(input: HookInput, hostSession: string | undefined): boolean {
  const sid = input.session_id;
  return typeof sid === "string" && sid !== "" && hostSession === sid;
}
