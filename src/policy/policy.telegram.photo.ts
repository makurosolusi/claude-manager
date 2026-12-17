import type { HookInput, PolicyResult } from "./policy.types.ts";
import { shellCalls } from "./policy.shell.ts";
import { cliWords } from "./policy.three.ts";

// What the main manager session may send the owner on Telegram: a screenshot (`telegram photo`) and a short text
// (`telegram send`), nothing else, and only the main session. A worker that tries gets its own rule,
// `worker:owner-channel`. Hook fast path: light imports only.

/** The MCP screenshot tool as the hook sees it (telegram.mcp.ts PHOTO_TOOL_NAME on the `cm` server). */
export const PHOTO_TOOL = "mcp__cm__telegram_photo";
/** The MCP text tool as the hook sees it (telegram.mcp.ts SEND_TOOL_NAME on the `cm` server). */
export const SEND_TOOL = "mcp__cm__telegram_send";
const SHELLS = ["Bash", "Monitor", "PowerShell"];
/** The CLI's `telegram` subcommands the main session may run; every other one is the owner's. */
const OWNER_SENDS = ["photo", "send"];

/** The CLI's own words are `telegram photo …` or `telegram send …`. */
export function isOwnerSendCli(argv: string[]): boolean {
  const words = cliWords(argv);
  return !!words && words[0] === "telegram" && OWNER_SENDS.includes(words[1] ?? "");
}

/** True for the two MCP tools the main session may use to reach the owner. */
export const isOwnerSendTool = (tool: string): boolean => tool === PHOTO_TOOL || tool === SEND_TOOL;

/** True when the tool call sends the owner a screenshot or a text: an MCP tool above, or a shell call running `claude-manager telegram photo|send` (also later in its words). */
export function sendsToOwner(input: HookInput): boolean {
  const tool = typeof input.tool_name === "string" ? input.tool_name : "";
  if (isOwnerSendTool(tool)) return true;
  const ti = input.tool_input && typeof input.tool_input === "object" && !Array.isArray(input.tool_input) ? (input.tool_input as Record<string, unknown>) : {};
  if (!SHELLS.includes(tool) || typeof ti.command !== "string") return false;
  return shellCalls(ti.command, tool === "PowerShell" ? "ps" : "sh").some((c) => c.argv.some((_, i) => isOwnerSendCli(c.argv.slice(i))));
}

/** The deny for a worker that tries to send the owner a text or a screenshot; nothing lifts it. */
export const workerChannelDeny = (row: string): PolicyResult => ({
  decision: "deny", row, cap: null, rule: "worker:owner-channel",
  reason: "claude-manager: only your manager's own session may send the owner a text or a screenshot on Telegram. Put what the owner should know in your report (or save the file and tell your manager where it is).",
});
