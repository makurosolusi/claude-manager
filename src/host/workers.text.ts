import { maskText } from "../claude/secret.mask.ts";
import { loadConfigSync } from "../config/config.store.ts";
import { KNOWN_TOOLS, PRESET_ROLES } from "../roles/roles.presets.ts";
import { BUILTIN_AGENTS } from "../roles/roles.registry.ts";
import { ALERT_TEXT_MAX, WATCH_LABEL_PREFIX } from "../verify/verify.types.ts";
import { hostLog } from "./host.state.ts";

// Agent-chosen names as the host's own texts may show them: a known one, or a neutral word, never the raw string.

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

/** One watchdog finding on a worker, as the watch line shows it. `detail` may quote a command: it is masked here. */
export interface WatchLine { rid: string; type: string; elapsedMin: number; expectedMin: number | null; detail: string; suggest: string }

/** The one-line `[watch …]` alert for a manager, at most ALERT_TEXT_MAX characters. */
export function watchText(w: WatchLine): string {
  const time = w.expectedMin === null ? `${w.elapsedMin}m` : `${w.elapsedMin}m/${w.expectedMin}m`;
  const line = `${WATCH_LABEL_PREFIX}${w.rid} ${safeType(w.type)} ${time} · ${maskText(w.detail).text} · suggest: ${w.suggest}`;
  return `${line.slice(0, ALERT_TEXT_MAX - 1)}]`;
}

/** The owner's notification title for a watch episode: kind, role and rid only, never command or brief text. */
export const watchTitle = (kind: string, type: string, rid: string): string => `${kind}: ${safeType(type)} ${rid}`;
