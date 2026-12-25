import { listSkills } from "../claude/md.catalog.ts";
import type { Config } from "../config/config.store.ts";
import type { McpTool } from "../mcp/mcp.server.ts";
import { centralRole } from "../mcp/mcp.central.ts";
import { buildTools } from "../mcp/mcp.tools.ts";
import { SHELL_TOOLS, TOOL_CAP } from "../policy/policy.eval.ts";
import { resolveRoles } from "../roles/roles.registry.ts";
import { KNOWN_TOOLS, type Role } from "../roles/roles.presets.ts";
import { type Access, accessOf, auditSnapshot } from "./tools.access.ts";
import { EXTRA_BUILTINS, REGISTRY } from "./tools.registry.ts";
import type { ToolRow } from "./tools.types.ts";

const CM_PREFIX = "mcp__cm__";

/** Every Claude Code tool name this program knows of. */
export const claudeToolNames = (): string[] => [...new Set([...KNOWN_TOOLS, ...Object.keys(TOOL_CAP), ...SHELL_TOOLS, ...EXTRA_BUILTINS])];

/** The claude-manager tools each kind of session is really offered on this machine, built by the same code as the MCP server. */
export function offeredCmTools(config: Config): { central: McpTool[]; member: McpTool[] } {
  const deps = { managerId: "", loadConfig: () => config, call: () => Promise.reject(new Error("tools audit: a listed tool is never called")) };
  const role = centralRole("") === "none" ? "none" : "member";
  return { central: buildTools(deps, false, "central"), member: buildTools(deps, false, role) };
}

/**
 * Every tool there is to audit: Claude Code's, claude-manager's as offered here, installed skills, and every name in the
 * recorded calls, described or not. `seen` null means nothing is new.
 */
export async function toolRows(config: Config, used: readonly string[], seen: ReadonlySet<string> | null): Promise<ToolRow[]> {
  const snap = auditSnapshot(config);
  const roles = resolveRoles(config);
  const offered = offeredCmTools(config);
  const cm = new Map<string, McpTool>([...offered.central, ...offered.member].map((t) => [`${CM_PREFIX}${t.name}`, t]));
  const has = (list: McpTool[], name: string) => list.some((t) => `${CM_PREFIX}${t.name}` === name);
  const roleAccess = (name: string, offeredTo: (role: Role) => boolean): ToolRow["roles"] =>
    roles.map((role) => ({ name: role.name, access: (offeredTo(role) ? accessOf(snap, role, name) : "no") as Access }));
  const isNew = (name: string) => seen !== null && !seen.has(name);

  const row = (name: string): ToolRow => {
    const entry = REGISTRY.get(name);
    const server = name.startsWith("mcp__") && !name.startsWith(CM_PREFIX) ? name.split("__")[1] : undefined;
    const isCm = name.startsWith(CM_PREFIX);
    const def = cm.get(name);
    return {
      name,
      origin: server !== undefined ? "mcp" : isCm ? "cm" : "claude-code",
      ...(server !== undefined ? { server } : {}),
      group: entry?.group ?? "other",
      does: entry?.does ?? null,
      reach: entry?.reach ?? null,
      roles: roleAccess(name, (role) => !isCm || has(role.name === "central" ? offered.central : offered.member, name)),
      ...(def ? { told: def.description, inputs: Object.keys((def.inputSchema.properties ?? {}) as object) } : {}),
      isNew: isNew(name),
    };
  };

  const rows = [...new Set([...claudeToolNames(), ...cm.keys(), ...used])].sort().map(row);
  const taken = new Set(rows.map((r) => r.name));
  const mayUseSkills = roleAccess("Skill", () => true);
  for (const skill of await listSkills(null)) {
    if (taken.has(skill.name)) continue;
    taken.add(skill.name);
    rows.push({ name: skill.name, origin: "skill", group: "skills", does: null, reach: null, roles: mayUseSkills, ...(skill.description ? { told: skill.description } : {}), isNew: isNew(skill.name) });
  }
  return rows;
}
