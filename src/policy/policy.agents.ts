import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { MAIN_ROW } from "./policy.presets.ts";
import type { HookInput, PolicyFs } from "./policy.types.ts";

// Agent-control guards (owner > manager > workers). Hook fast path: sync read only, no sqlite, light imports.

/**
 * Tool names that stop an agent or a background shell, current and legacy. `KillShell` (an older name of TaskStop for
 * background shells) and `KillBash` (older still) come from earlier Claude Code releases and are not in the current
 * tools reference, so they could not be verified there; blocking a name that no longer exists costs nothing.
 */
const STOP_TOOLS = new Set(["TaskStop", "KillShell", "KillBash"]);
/** Agent-control tools a worker may never call. `TeamDelete` (agent teams) is likewise unverified in the current docs. */
const AGENT_TOOLS = new Set([...STOP_TOOLS, "SendMessage", "TeamDelete"]);
/** The one row allowed to control agents besides main. */
const MANAGER_ROW = "manager";
export const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** A worker-state file is a few ids; anything bigger is not ours, so the guard stays off. */
const STATE_MAX_CHARS = 64 * 1024;

export const AGENT_CONTROL_RULE = "worker:agent-control";
export const UNSAFE_STOP_RULE = "worker:unsafe-stop";
export const AGENT_CONTROL_REASON =
  "claude-manager policy: workers never stop, pause or message other agents or the manager; only the manager and the owner do. " +
  "Finish your task, or end it with a report saying what should be stopped and why.";

export const CM_TOOLS_RULE = "worker:cm-tools";
export const MAIN_CM_TOOLS_RULE = "main:cm-tools";
/** claude-manager's own MCP tools (grant_worker, request_policy_change, …): the manager's, never a worker's. */
const CM_TOOL_PREFIX = "mcp__cm__";
export const CM_TOOLS_REASON =
  "claude-manager policy: workers never call claude-manager's own tools (mcp__cm__*); only the manager does. " +
  "Finish your task, or end it with a report saying what you need from the manager.";

export interface AgentBlock { rule: string; reason: string }

/**
 * `mcp__cm__*` calls: hard deny for every worker row (never escalated, never grantable); for main, `allow` only in the
 * host's own manager child (CLAUDE_MANAGER_HOST_SESSION equals the hook's session_id), else null (the cell decides).
 * A `manager`-type subagent (it has an agent_id) is a worker here too: only the host's manager session holds these tools.
 */
export function cmToolsDecision(row: string, tool: string, input: HookInput, hostSession: string | undefined): "deny" | "allow" | null {
  if (!tool.startsWith(CM_TOOL_PREFIX)) return null;
  if (row !== MAIN_ROW) return "deny";
  const sid = input.session_id;
  return typeof sid === "string" && sid !== "" && hostSession === sid ? "allow" : null;
}

/** Target id of a TaskStop call, or null when the input names none. */
function stopTarget(ti: Record<string, unknown>): string | null {
  const id = ti.task_id ?? ti.shell_id ?? ti.id;
  return typeof id === "string" && id ? id : null;
}

/** Every string id in one `unsafe` entry: an id, a list of ids, or an object of ids (task, agent, tool-use id). */
const entryIds = (e: unknown): unknown[] => (Array.isArray(e) ? e : e && typeof e === "object" ? Object.values(e) : [e]);

/**
 * Every known id (task, agent, tool-use id) of workers running a git or owner-only command, from
 * `host/workers/<managerId>.json`; a stop matches by any of them. Empty when unreadable.
 */
function unsafeWorkers(managerId: unknown, fs: PolicyFs): string[] {
  if (typeof managerId !== "string" || !SESSION_ID_RE.test(managerId)) return [];
  try {
    const text = fs.readText(join(appDir(), "host", "workers", `${managerId}.json`));
    if (text === null || text.length > STATE_MAX_CHARS) return [];
    const unsafe = (JSON.parse(text) as { unsafe?: unknown } | null)?.unsafe;
    return Array.isArray(unsafe) ? unsafe.flatMap(entryIds).filter((s): s is string => typeof s === "string" && s !== "") : [];
  } catch {
    // Fail open for the guard only: a bad state file must never lock the manager out of TaskStop.
    return [];
  }
}

/**
 * Hard deny for agent-control tools (never overridable, never escalated). Workers (every row but main/manager,
 * including unknown) may not call any of them. Main and manager may stop, except a worker mid git/owner-only command.
 */
export function agentBlock(row: string, tool: string, ti: Record<string, unknown>, input: HookInput, fs: PolicyFs): AgentBlock | null {
  if (row !== MAIN_ROW && row !== MANAGER_ROW) {
    // ponytail: a worker can't TaskStop its own background Bash. Allow it when the target id has no subagents/agent-<id>.jsonl.
    // ponytail: only the row literally named `manager` is exempt. A custom manager role needs a `managerRows` snapshot field.
    return AGENT_TOOLS.has(tool) ? { rule: AGENT_CONTROL_RULE, reason: AGENT_CONTROL_REASON } : null;
  }
  if (!STOP_TOOLS.has(tool)) return null;
  const id = stopTarget(ti);
  if (id === null || !unsafeWorkers(input.session_id, fs).includes(id)) return null;
  return {
    rule: UNSAFE_STOP_RULE,
    reason: `worker ${id} is running a git or owner-only command; wait until list_workers shows it idle, then stop it.`,
  };
}
