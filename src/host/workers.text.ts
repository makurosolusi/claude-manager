import { loadConfigSync } from "../config/config.store.ts";
import { agentCli } from "../policy/policy.cli.command.ts";
import { KNOWN_TOOLS, PRESET_ROLES } from "../roles/roles.presets.ts";
import { BUILTIN_AGENTS } from "../roles/roles.registry.ts";
import { hostLog } from "./host.state.ts";

// Agent-chosen names as the host's own texts may show them: a known one, or a neutral word, never the raw string.

const MIN_MS = 60_000;
/** Tools Claude Code has that roles can't list (KNOWN_TOOLS). */
const OTHER_TOOLS = ["Task", "MultiEdit", "ToolSearch", "AskUserQuestion", "ExitPlanMode"];
const TOOLS = new Set([...KNOWN_TOOLS, ...OTHER_TOOLS]);
const ROLES = new Set([...BUILTIN_AGENTS, ...PRESET_ROLES.map((r) => r.name)]);

function isCustomRole(type: string): boolean {
  try {
    return Object.hasOwn(loadConfigSync().customRoles, type);
  } catch (err) {
    hostLog(`worker label: the config can't be read, custom roles show as "worker": ${(err as Error).message}`);
    return false;
  }
}

/** A worker's type: a built-in agent, preset or custom role name, else "worker". */
export const safeType = (type: string): string => (ROLES.has(type) || isCustomRole(type) ? type : "worker");
/** A tool's name when it is a known tool, else "tool". */
export const safeTool = (name: string): string => (TOOLS.has(name) ? name : "tool");

export interface StalledWorker { agentId: string; type: string; idleMs: number; tool?: string }

const check = () => `mcp__cm__status / \`${agentCli()} workers status\``;
const who = (w: StalledWorker) =>
  `${safeType(w.type)} (${w.agentId}) has been idle ${Math.floor(w.idleMs / MIN_MS)} min${w.tool ? `, last tool ${safeTool(w.tool)}` : ""}`;

/** The wake-up text for one or more stalled workers. */
export function stallText(ws: StalledWorker[]): string {
  if (ws.length === 1) return `Worker ${who(ws[0]!)}. Check it (${check()}), then TaskStop it and relaunch with a smaller brief.`;
  return `${ws.length} workers went quiet: ${ws.map(who).join("; ")}. Check them (${check()}), then TaskStop each stuck one and relaunch it with a smaller brief.`;
}
