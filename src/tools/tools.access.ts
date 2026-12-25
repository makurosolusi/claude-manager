import type { Config } from "../config/config.store.ts";
import { compileSnapshot } from "../policy/policy.compile.ts";
import { decide } from "../policy/policy.eval.ts";
import type { PolicyFs, PolicySnapshot } from "../policy/policy.types.ts";
import type { Role } from "../roles/roles.presets.ts";
import type { ToolRow } from "./tools.types.ts";

export type Access = ToolRow["roles"][number]["access"];

/** Roles that run a main session; every other role runs as a subagent, where the fixed worker denies apply. */
const MAIN_ROLES = new Set(["manager", "central"]);
/** A folder that is nobody's: the policy check must not judge a probe by where this process happens to run. */
const PROBE_CWD = "/tools-audit-probe";
/** Inputs that separate a tool's read part from its change part; every other tool is judged by an empty input. */
const PROBES: Record<string, Record<string, unknown>[]> = { mcp__cm__sleep: [{ action: "status" }, { action: "on" }] };
const NO_FILES: PolicyFs = { realpath: () => null, readText: () => null };

/** A `tools`/`disallowedTools` entry that names the tool, or the whole MCP server it belongs to. `Bash(git:*)` names Bash. */
function names(list: readonly string[], tool: string): boolean {
  const server = /^mcp__(.+?)__/.exec(tool)?.[1];
  return list.some((e) => e === tool || (!!server && (e === `mcp__${server}` || e === `mcp__${server}__*`)));
}

const listed = (role: Role, tool: string): boolean =>
  role.tools ? names(role.tools.map((e) => e.replace(/\(.*$/, "")), tool) : !names(role.disallowedTools ?? [], tool);

/** The protection as compiled now, without tonight's sleep window; null when protection was never installed (no hook). */
export function auditSnapshot(config: Config): PolicySnapshot | null {
  return config.policy ? { ...compileSnapshot(config), sleep: undefined } : null;
}

function judged(snap: PolicySnapshot, role: Role, tool: string, input: Record<string, unknown>): Access {
  const agent_id = MAIN_ROLES.has(role.name) ? undefined : "tools-audit";
  const r = decide({ tool_name: tool, tool_input: input, cwd: PROBE_CWD, agent_type: role.name, agent_id }, snap, NO_FILES);
  if (r.decision === "ask" || r.rule.startsWith("to-manager:")) return "ask";
  return r.decision === "deny" ? "no" : "yes";
}

/** Whether `role` may use `tool`: its tool list first, then the policy. Part allowed and part refused is "ask", never "no". */
export function accessOf(snap: PolicySnapshot | null, role: Role, tool: string): Access {
  if (!listed(role, tool)) return "no";
  if (!snap) return "yes";
  const all = (PROBES[tool] ?? [{}]).map((input) => judged(snap, role, tool, input));
  return all.every((a) => a === all[0]) ? all[0]! : "ask";
}
