import type { HookInput, PolicyResult } from "./policy.types.ts";
import { shellCalls } from "./policy.shell.ts";
import { cliWords } from "./policy.three.ts";

// Screenshots to the owner (Telegram phase 2): the one owner-channel action an agent may take, and only the main manager
// session. A worker that tries it gets its own rule, `worker:owner-channel`. Hook fast path: light imports only.

/** The MCP screenshot tool as the hook sees it (telegram.mcp.ts PHOTO_TOOL_NAME on the `cm` server). */
export const PHOTO_TOOL = "mcp__cm__telegram_photo";
const SHELLS = ["Bash", "Monitor", "PowerShell"];

/** The CLI's own words are `telegram photo …`. */
export function isPhotoCli(argv: string[]): boolean {
  const words = cliWords(argv);
  return !!words && words[0] === "telegram" && words[1] === "photo";
}

/** True when the tool call sends a screenshot: the MCP tool, or a shell call running `claude-manager telegram photo` (also later in its words). */
export function sendsPhoto(input: HookInput): boolean {
  const tool = typeof input.tool_name === "string" ? input.tool_name : "";
  if (tool === PHOTO_TOOL) return true;
  const ti = input.tool_input && typeof input.tool_input === "object" && !Array.isArray(input.tool_input) ? (input.tool_input as Record<string, unknown>) : {};
  if (!SHELLS.includes(tool) || typeof ti.command !== "string") return false;
  return shellCalls(ti.command, tool === "PowerShell" ? "ps" : "sh").some((c) => c.argv.some((_, i) => isPhotoCli(c.argv.slice(i))));
}

/** The deny for a worker that tries to send a screenshot; nothing lifts it. */
export const workerChannelDeny = (row: string): PolicyResult => ({
  decision: "deny", row, cap: null, rule: "worker:owner-channel",
  reason: "claude-manager: only your manager's own session may send the owner a screenshot on Telegram. Save the file and tell your manager where it is.",
});
