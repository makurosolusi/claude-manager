import type { Config } from "../config/config.store.ts";
import { REQUEST_REASON_MAX, validateRequest } from "../policy/policy.request.ts";
import { HostCallError } from "../host/host.client.ts";
import type { HostCall, PolicyRequestReply } from "../host/host.types.ts";
import { toolError, toolOk, type McpTool } from "./mcp.server.ts";

/**
 * Dormant fallback: the `approve` permission-prompt tool. Approvals normally arrive over the chat process's stdio
 * (`can_use_tool`). Flip this only if a live check shows stdio does not deliver them (PLAN/11 §4.2).
 */
export const APPROVE_TOOL_ENABLED = false;

export interface ToolDeps {
  managerId: string;
  /** Sends one request to the host (the single writer of policy-requests.json); rejects with `HostDownError` / `HostCallError`. */
  call: (req: HostCall) => Promise<unknown>;
  loadConfig: () => Config | Promise<Config>;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const optStr = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const HOST_DOWN = "claude-manager host is not reachable";
const reasonOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

function requestTool(d: ToolDeps): McpTool {
  return {
    name: "request_policy_change",
    description:
      "Ask the owner to change a worker permission, e.g. when a worker is blocked by policy. Returns at once; the owner decides and you get a message. " +
      "Don't retry the blocked step until then. Push can't be requested.",
    inputSchema: {
      type: "object",
      properties: {
        changes: {
          type: "array", minItems: 1, maxItems: 4,
          items: {
            type: "object",
            properties: { row: { type: "string", description: "worker role name" }, capability: { type: "string" }, decision: { enum: ["allow", "ask", "deny"] } },
            required: ["row", "capability", "decision"],
          },
        },
        reason: { type: "string", maxLength: REQUEST_REASON_MAX },
        blocked: { type: "object", properties: { worker: { type: "string" }, tool: { type: "string" } } },
      },
      required: ["changes", "reason"],
    },
    async handler(args) {
      const reason = optStr(args.reason);
      if (!reason || reason.length > REQUEST_REASON_MAX) return toolError(`reason must be 1 to ${REQUEST_REASON_MAX} characters.`);
      // `cap` is accepted for `capability`: the same cell, a shorter name.
      const items = Array.isArray(args.changes) ? args.changes.map((c) => (isRecord(c) && c.capability === undefined && c.cap !== undefined ? { ...c, capability: c.cap } : c)) : args.changes;
      let config: Config;
      try {
        config = await d.loadConfig();
      } catch (err) {
        return toolError(`could not read the claude-manager config (${reasonOf(err)}). Not filed; say so in your report.`);
      }
      const v = validateRequest(config, items);
      if (!v.ok) return toolError(v.toolError);
      if ("alreadySet" in v) return toolOk(v.message);
      const blocked = isRecord(args.blocked) ? { worker: optStr(args.blocked.worker), tool: optStr(args.blocked.tool) } : undefined;
      let res: unknown;
      try {
        res = await d.call({
          verb: "policy.request",
          args: {
            managerId: d.managerId, changes: v.changes, reason,
            ...(blocked && (blocked.worker || blocked.tool) ? { blocked: { ...(blocked.worker ? { worker: blocked.worker } : {}), ...(blocked.tool ? { tool: blocked.tool } : {}) } } : {}),
          },
        });
      } catch (err) {
        // A 400 is the host refusing the request itself; its message is for the manager. Anything else: not filed.
        if (err instanceof HostCallError && err.status === 400) return toolError(err.message);
        return toolError(`${HOST_DOWN} (${reasonOf(err)}). The request was NOT filed and nothing was approved; ask the owner in your report.`);
      }
      const reply = res as Partial<PolicyRequestReply> | null;
      if (reply?.status === "filed" && typeof reply.id === "string") return toolOk(JSON.stringify({ status: "filed", id: reply.id, message: reply.message }));
      if (reply?.status === "answered" && typeof reply.message === "string") return toolOk(reply.message);
      return toolError(`${HOST_DOWN}: unexpected answer. The request was NOT filed and nothing was approved; ask the owner in your report.`);
    },
  };
}

const denyBody = (message: string) => toolOk(JSON.stringify({ behavior: "deny", message }));

/** The fallback permission-prompt tool. Never allows on error; allow bodies come from the host (`toCliResult`) only. */
function approveTool(d: ToolDeps): McpTool {
  return {
    name: "approve",
    description: "Permission prompt tool: asks the owner to allow or deny a tool call.",
    inputSchema: {
      type: "object",
      properties: { tool_name: { type: "string" }, input: { type: "object" }, tool_use_id: { type: "string" } },
      required: ["tool_name", "input"],
    },
    async handler(args) {
      try {
        const toolUseId = optStr(args.tool_use_id);
        const res = await d.call({
          verb: "approval.request",
          args: { sessionId: d.managerId, toolName: String(args.tool_name ?? ""), input: isRecord(args.input) ? args.input : {}, ...(toolUseId ? { toolUseId } : {}) },
        });
        if (isRecord(res) && res.behavior === "allow" && isRecord(res.updatedInput)) return toolOk(JSON.stringify({ behavior: "allow", updatedInput: res.updatedInput }));
        if (isRecord(res) && res.behavior === "deny" && typeof res.message === "string") return denyBody(res.message);
        return denyBody(`${HOST_DOWN}: unexpected answer; report to the owner`);
      } catch (err) {
        return denyBody(`${HOST_DOWN} (${reasonOf(err)}); report to the owner`);
      }
    },
  };
}

/** `list_workers`: this manager's background workers as the host tracks them (status, who stopped or paused them). */
function listWorkersTool(d: ToolDeps): McpTool {
  return {
    name: "list_workers",
    description: "List your background workers as the host tracks them: type, status, and whether the owner stopped or paused one. Don't restart a worker the owner stopped.",
    inputSchema: { type: "object", properties: {} },
    async handler() {
      try {
        return toolOk(JSON.stringify(await d.call({ verb: "workers.list", args: { managerId: d.managerId } })));
      } catch (err) {
        const why = err instanceof HostCallError ? err.message : `${HOST_DOWN} (${reasonOf(err)})`;
        return toolError(`list_workers failed: ${why}`);
      }
    },
  };
}

/** The tools this server offers; `approve` only when the dormant flag (or the override) is on. */
export function buildTools(d: ToolDeps, approve = APPROVE_TOOL_ENABLED): McpTool[] {
  const tools = [requestTool(d), listWorkersTool(d)];
  return approve ? [approveTool(d), ...tools] : tools;
}
