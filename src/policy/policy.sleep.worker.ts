import { shellCalls } from "./policy.shell.ts";
import { cliWords } from "./policy.three.ts";
import type { HookInput } from "./policy.types.ts";

// Sleep mode is a main manager's to turn on or off, never a worker's (owner order 2026-12-18). The app layer cannot tell a
// worker from its manager (they share one env), so the hook denies the worker's call at every protection level.
// Hook fast path: light imports only.

/** The MCP tool a main manager turns sleep on and off with (mcp.sleep.ts). */
export const SLEEP_TOOL = "mcp__cm__sleep";
const SHELLS = ["Bash", "Monitor", "PowerShell"];
const TOGGLES = ["on", "off"];
/** A quoted string: what `grep "sleep on"`, `git commit -m "..."` or `bun test -t '...'` pass as text. */
const QUOTED = /"(?:[^"\\]|\\.)*"|'[^']*'/g;
/** What, outside quotes, could run the CLI: its name, a source run, a variable, a backtick, eval or xargs. */
const NAMES_CLI = /claude-manager|cli\.(?:ts|js|mjs)\b|\$[{\w]|`|\beval\b|\bxargs\b/;
/** `sleep on|off|extend` as words in a command's text; the shell's own `sleep 5` never matches. */
const INDIRECT = /(?:^|[\s"'`;|&(=])sleep\s+(?:on|off|extend)(?=$|[\s"'`;|&)])/i;
/** A shell interpreter as a command word, behind sudo/env/exec: `bash`, `/bin/sh`, `env zsh`, `pwsh`. */
const SHELL_CMD = String.raw`(?:(?:sudo|exec|command|env(?:\s+\w+=\S*)*)\s+)*(?:\S*/)?(?:ba|[zdkac]|tc)?sh\b|(?:\S*/)?(?:pwsh|powershell)\b`;
/**
 * A shell (or xargs) that is fed text rather than a script file: after a pipe, a here-string or heredoc, or `-c`.
 * `bash script.sh` is none of these; its text is not ours to read.
 */
const FED_SHELL = new RegExp(String.raw`\|&?\s*(?:${SHELL_CMD}|(?:sudo\s+)?xargs\b)|(?:^|[\s;&(|])(?:${SHELL_CMD})[^|;&\n]*(?:<<|\s-\w*c\b)`, "i");
/** The CLI named anywhere in the raw text, quotes included: the inner script of `echo '…' | bash`. */
const RAW_CLI = /claude-manager|cli\.(?:ts|js|mjs)\b/;
/** The MCP tool's reading action, free for a worker like `sleep status`. */
const MCP_READS = ["status"];

/** True when the call turns sleep on, off or longer: `claude-manager sleep on|off` (also later in a command's words) or the `sleep` MCP tool with a changing action. */
export function togglesSleep(input: HookInput): boolean {
  const tool = typeof input.tool_name === "string" ? input.tool_name : "";
  const ti = input.tool_input && typeof input.tool_input === "object" && !Array.isArray(input.tool_input) ? (input.tool_input as Record<string, unknown>) : {};
  if (tool === SLEEP_TOOL) return !MCP_READS.includes(String(ti.action));
  if (!SHELLS.includes(tool) || typeof ti.command !== "string") return false;
  // The words themselves, wherever they sit: `c=claude-manager; $c sleep on`, `echo "sleep on" | xargs claude-manager`. A worker has
  // no reason to write them; a script file that holds them (`bash s.sh`) is not read (known limit; the manager's own env is shared).
  if (INDIRECT.test(ti.command) && NAMES_CLI.test(ti.command.replace(QUOTED, '""'))) return true;
  // The text a shell is fed sits inside quotes (`echo 'claude-manager sleep on' | bash`, `bash <<< '…'`), which the check above blanks.
  if (INDIRECT.test(ti.command) && RAW_CLI.test(ti.command) && FED_SHELL.test(ti.command)) return true;
  return shellCalls(ti.command, tool === "PowerShell" ? "ps" : "sh").some((c) => c.argv.some((_, i) => {
    const words = cliWords(c.argv.slice(i));
    return !!words && words[0] === "sleep" && TOGGLES.includes(words[1] ?? "");
  }));
}
