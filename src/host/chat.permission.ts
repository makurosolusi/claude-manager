/**
 * Approval transport adapter: `--permission-prompt-tool stdio` (manager decision, v0.6.0 §6).
 * The CLI asks with a stdout `control_request` of subtype `can_use_tool`; the host answers on stdin with a
 * `control_response`. Everything that knows this wire shape lives here, so an MCP relay (§6.1) can replace it
 * if the stdio path ever stops working. The request and answer shapes match a logged-in claude 2.1.332 run (PLAN/13
 * §2.1, F5/F7): allow with `updatedInput`, deny with `message`. Only `agent_id` on a subagent's request is unverified (F8).
 * `permission_suggestions` and `updatedPermissions` are verified on claude 2.1.335 (test/fixtures/stream-json/real/).
 */

/** CLI flags that route permission prompts to the host over stdio. */
export const PERMISSION_ARGV = ["--permission-prompt-tool", "stdio"] as const;

/** One pending tool approval, as the host sees it. */
export interface PermissionRequest {
  requestId: string;
  toolName: string;
  input: Record<string, unknown>;
  toolUseId: string | null;
  agentId: string | null;
  /** The CLI's `permission_suggestions` (real shapes: `setMode`, `addRules`, `addDirectories`), sent back verbatim as `updatedPermissions` on "always". */
  suggestions: PermissionUpdate[];
}

/** One permission update the CLI suggested (`type` plus its own fields); opaque to the host. */
export type PermissionUpdate = Record<string, unknown> & { type: string };

/** The owner's answer. An allow without `updatedInput` is sent with the original input (the CLI requires one). */
export type PermissionResult =
  | { behavior: "allow"; updatedInput?: Record<string, unknown>; updatedPermissions?: PermissionUpdate[] }
  | { behavior: "deny"; message: string };

type Json = Record<string, any>;

/** Returns the request when `msg` is a `can_use_tool` control_request, else null. */
export function parsePermissionRequest(msg: Json): PermissionRequest | null {
  if (msg.type !== "control_request" || msg.request?.subtype !== "can_use_tool") return null;
  const r = msg.request;
  return {
    requestId: String(msg.request_id ?? ""),
    toolName: String(r.tool_name ?? ""),
    input: r.input && typeof r.input === "object" ? r.input : {},
    toolUseId: typeof r.tool_use_id === "string" ? r.tool_use_id : null,
    agentId: typeof r.agent_id === "string" ? r.agent_id : null,
    suggestions: Array.isArray(r.permission_suggestions) ? r.permission_suggestions.filter((s: unknown): s is PermissionUpdate => !!s && typeof (s as Json).type === "string") : [],
  };
}

/** The stdin line that answers `req` with `result`. */
export function permissionResponse(req: PermissionRequest, result: PermissionResult): Json {
  const response =
    result.behavior === "allow"
      ? {
          behavior: "allow", updatedInput: result.updatedInput ?? req.input,
          ...(result.updatedPermissions?.length ? { updatedPermissions: result.updatedPermissions } : {}),
        }
      : { behavior: "deny", message: result.message };
  return { type: "control_response", response: { subtype: "success", request_id: req.requestId, response } };
}
