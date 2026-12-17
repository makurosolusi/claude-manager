import { agentCli } from "./policy.cli.command.ts";
import { isMainSession } from "./policy.eval.ts";
import { baseName, shellCalls, type Call } from "./policy.shell.ts";
import type { HookInput, PolicyResult } from "./policy.types.ts";

// PreToolUse: a browser an agent starts outside `claude-manager browser` (agent-browser, Playwright, Chrome with a
// debugging port, the Playwright MCP) skips the owner's tile, the lock, the pause and the ledger. The call is refused
// with the command to use instead, and the refusal is the flagged audit row (rule `browser:outofband:<form>`).
// Hook fast path: no spawn, no network; a command with none of the three marker words is not even parsed.
// ponytail: a seat belt like policy.shell.ts: a script file on disk that imports playwright is not read.

export const OUT_OF_BAND_RULE = "browser:outofband";
export type OutOfBandForm = "agent-browser" | "playwright" | "playwright-script" | "chrome-debug-port" | "playwright-mcp";

const SHELL_TOOLS: readonly string[] = ["Bash", "Monitor", "PowerShell"];
const MARKERS = /agent-browser|playwright|remote-debugging/i;
const AB_RE = /^agent-browser(?:-[\w.]+)?$/;
const PLAYWRIGHT_PKG_RE = /^(?:playwright|playwright-core|@playwright\/[\w-]+)(?:@[\w.^~-]+)?$/;
const PKG_RUNNERS: readonly string[] = ["npm", "pnpm", "yarn", "bun", "deno"];
const SCRIPT_RUNNERS = /^(?:node|nodejs|bun|deno|tsx|ts-node|python|python3|py)$/;
const IMPORT_RE = /(?:require\(\s*|from\s+|import\s*\(?\s*)['"]?(?:playwright|playwright-core|@playwright\/[\w-]+)['"]?|from\s+playwright[.\w]*\s+import|import\s+playwright\b/;
const DEBUG_PORT_RE = /^--remote-debugging-(?:port|pipe|address)\b/;
const MCP_RE = /^mcp__[a-z0-9_-]*playwright/i;
const NAME_RE = /^[A-Za-z0-9_.:-]{1,64}$/;

/** The agent-browser verbs that claude-manager browser takes as they are: it ran `agent-browser <verb> …`, so it runs `claude-manager browser <verb> …`. */
const VERB_RE = /^[a-z][a-z-]{1,20}$/;
/** Playwright MCP tool -> the claude-manager browser command that does the same. */
const MCP_EQUIVALENT: Record<string, string> = {
  browser_navigate: 'browser open <url> --task "what you do here"', browser_snapshot: "browser snapshot", browser_click: "browser click <ref>",
  browser_type: "browser fill <ref> <text>", browser_take_screenshot: "browser shot", browser_close: "browser close <id>",
};
const OPEN = 'browser open <url> --task "what you do here"';

/** Package-manager verbs that run a package's program (`npm exec playwright`, `pnpm dlx playwright`, `bun x playwright`). */
const EXEC_VERBS: readonly string[] = ["exec", "dlx", "x"];
/** Playwright subcommands that open no browser. */
const BENIGN: readonly string[] = ["install", "install-deps", "uninstall", "--version", "-V", "--help", "-h"];

/** True when the package manager call runs Playwright's program (not `add playwright`). */
function runsPlaywright(name: string, rest: readonly string[]): boolean {
  const words = rest.filter((w) => !w.startsWith("-") || BENIGN.includes(w));
  const at = EXEC_VERBS.includes(words[0] ?? "") ? words.findIndex((w, i) => i > 0 && i < 4 && PLAYWRIGHT_PKG_RE.test(w)) : name !== "npm" && PLAYWRIGHT_PKG_RE.test(words[0] ?? "") ? 0 : -1;
  return at >= 0 && !isBenign(words.slice(at + 1));
}
const isBenign = (after: readonly string[]) => after.slice(0, 2).some((w) => BENIGN.includes(w));

/** The form of one parsed call, or null. */
function formOf(call: Call, text: string): OutOfBandForm | null {
  const [head = "", ...rest] = call.argv;
  const name = baseName(head);
  if (AB_RE.test(name)) return "agent-browser";
  if (call.argv.some((w) => DEBUG_PORT_RE.test(w))) return "chrome-debug-port";
  if (PLAYWRIGHT_PKG_RE.test(name) || PLAYWRIGHT_PKG_RE.test(head)) return isBenign(rest) ? null : "playwright";
  if (PKG_RUNNERS.includes(name) && runsPlaywright(name, rest)) return "playwright";
  if (SCRIPT_RUNNERS.test(name) && IMPORT_RE.test(text)) return "playwright-script";
  return null;
}

/** The first out-of-band form in a shell command, with the call that showed it. */
export function outOfBandIn(command: string, dialect: "sh" | "ps" = "sh"): { form: OutOfBandForm; call: Call } | null {
  if (!MARKERS.test(command)) return null;
  for (const call of shellCalls(command, dialect)) {
    const form = formOf(call, command);
    if (form) return { form, call };
  }
  return null;
}

/** What to run instead, in plain words with the command. */
function instead(form: OutOfBandForm, call: Call): string {
  const cli = agentCli();
  if (form === "agent-browser") {
    const verb = call.argv[1] ?? "";
    return VERB_RE.test(verb) && verb !== "open" ? `${cli} browser ${verb} …` : `${cli} ${OPEN}`;
  }
  return `${cli} ${OPEN}`;
}

const FORM_TEXT: Record<OutOfBandForm, string> = {
  "agent-browser": "agent-browser run directly", playwright: "Playwright", "playwright-script": "a script that uses Playwright",
  "chrome-debug-port": "Chrome with a debugging port", "playwright-mcp": "the Playwright MCP browser",
};

function refusal(form: OutOfBandForm, input: HookInput, command: string): PolicyResult {
  const name = typeof input.agent_type === "string" && NAME_RE.test(input.agent_type) ? input.agent_type : null;
  return {
    decision: "deny", row: name ?? (isMainSession(input) ? "main" : "unknown"), cap: null, rule: `${OUT_OF_BAND_RULE}:${form}`,
    reason: `claude-manager: ${FORM_TEXT[form]} opens a browser the owner cannot see, pause or replay. Use \`${command}\` instead: ` +
      `\`claude-manager browser\` keeps the owner's tile, the pause, the lock and the log. Open one with \`open\`, then \`snapshot\`, \`click <ref>\`, \`fill <ref> <text>\` and \`shot\`. This attempt was logged.`,
  };
}

/** The refusal for a Bash/Monitor/PowerShell call or a Playwright MCP tool that opens a browser outside `claude-manager browser`, or null. */
export function outOfBandResult(input: HookInput): PolicyResult | null {
  const tool = typeof input.tool_name === "string" ? input.tool_name : "";
  if (MCP_RE.test(tool)) {
    const step = MCP_EQUIVALENT[tool.split("__").pop() ?? ""] ?? OPEN;
    return refusal("playwright-mcp", input, `${agentCli()} ${step}`);
  }
  if (!SHELL_TOOLS.includes(tool)) return null;
  const ti = input.tool_input as { command?: unknown } | undefined;
  if (typeof ti?.command !== "string") return null;
  const hit = outOfBandIn(ti.command, tool === "PowerShell" ? "ps" : "sh");
  return hit ? refusal(hit.form, input, instead(hit.form, hit.call)) : null;
}
