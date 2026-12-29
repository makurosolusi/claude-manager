import { agentCli } from "./policy.cli.command.ts";
import { isMainSession } from "./policy.eval.ts";
import { baseName, shellCalls, withScripts, type Call } from "./policy.shell.ts";
import type { HookInput, PolicyResult } from "./policy.types.ts";

// PreToolUse: a browser an agent starts outside `claude-manager browser` (agent-browser, Playwright, Chrome with a
// debugging port, the Playwright MCP) skips the owner's tile, the lock, the pause and the ledger. The call is refused
// with the command to use instead, and the refusal is the flagged audit row (rule `browser:outofband:<form>`).
// Hook fast path: no spawn, no network; a command with none of the three marker words is not even parsed.
// ponytail: a seat belt like policy.shell.ts: a script file on disk that imports playwright is not read.

export const OUT_OF_BAND_RULE = "browser:outofband";
export type OutOfBandForm = "agent-browser" | "playwright" | "playwright-script" | "chrome-debug-port" | "playwright-mcp" | "playwright-test" | "playwright-test-script";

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
  browser_wait_for: "browser wait --text <text>",
};
const OPEN = 'browser open <url> --task "what you do here"';

/** Package-manager verbs that run a package's program (`npm exec playwright`, `pnpm dlx playwright`, `bun x playwright`). */
const EXEC_VERBS: readonly string[] = ["exec", "dlx", "x"];
/** Playwright subcommands that open no browser. */
const BENIGN: readonly string[] = ["install", "install-deps", "uninstall", "--version", "-V", "--help", "-h"];

/** The arguments Playwright's program gets when the package manager call runs it (not `add playwright`), else null. */
function playwrightArgs(name: string, rest: readonly string[]): string[] | null {
  const words = rest.filter((w) => !w.startsWith("-") || BENIGN.includes(w));
  const at = EXEC_VERBS.includes(words[0] ?? "") ? words.findIndex((w, i) => i > 0 && i < 4 && PLAYWRIGHT_PKG_RE.test(w)) : name !== "npm" && PLAYWRIGHT_PKG_RE.test(words[0] ?? "") ? 0 : -1;
  return at < 0 ? null : rest.slice(rest.indexOf(words[at]!) + 1);
}
const isBenign = (after: readonly string[]) => after.slice(0, 2).some((w) => BENIGN.includes(w));
/** Playwright subcommands of a test run: the project's own e2e suite, allowed with a note. */
const TEST_SUBS: readonly string[] = ["test", "show-report", "merge-reports"];
/** A script path inside the project's own test folders. */
const TEST_PATH_RE = /(?:^|\/)(?:tests?|e2e|__tests__)\//;
/** Flags that give the runner its code on the command line: a one-off, never a project test. */
const INLINE_RE = /^(?:-e|-p|--eval|--print|--input-type(?:=.*)?|-c|-)$/;

/** The form of Playwright's own program with these arguments: a test run (allowed) or ad-hoc browsing; null when it opens nothing. */
function playwrightForm(args: readonly string[]): OutOfBandForm | null {
  if (isBenign(args)) return null;
  return TEST_SUBS.includes(args.find((w) => !w.startsWith("-")) ?? "") ? "playwright-test" : "playwright";
}

/** The form of one parsed call, or null. `fed`: the runner may get its code from a heredoc. */
function formOf(call: Call, text: string, fed: boolean): OutOfBandForm | null {
  const [head = "", ...rest] = call.argv;
  const name = baseName(head);
  if (AB_RE.test(name)) return "agent-browser";
  if (call.argv.some((w) => DEBUG_PORT_RE.test(w))) return "chrome-debug-port";
  if (PLAYWRIGHT_PKG_RE.test(name) || PLAYWRIGHT_PKG_RE.test(head)) return playwrightForm(rest);
  const args = PKG_RUNNERS.includes(name) ? playwrightArgs(name, rest) : null;
  if (args) return playwrightForm(args);
  if (SCRIPT_RUNNERS.test(name) && IMPORT_RE.test(text)) {
    const inline = rest.some((w) => INLINE_RE.test(w)) || fed;
    const inTests = rest[0] === "test" || rest.some((w) => !w.startsWith("-") && TEST_PATH_RE.test(w));
    return !inline && inTests ? "playwright-test-script" : "playwright-script";
  }
  return null;
}

/** The forms that are a project's own e2e run: allowed, with the audit row and a note. */
export const ALLOWED_FORMS: readonly OutOfBandForm[] = ["playwright-test", "playwright-test-script"];

/**
 * The first out-of-band form in a shell command, with the call that showed it. The typed calls come before those of a script handed
 * to a shell, so a test run in a script hides none of them; a script's own `<<` is not its runners' code.
 */
export function outOfBandIn(command: string, dialect: "sh" | "ps" = "sh"): { form: OutOfBandForm; call: Call } | null {
  if (!MARKERS.test(command)) return null;
  const typed = new Set(shellCalls(command, dialect));
  for (const call of new Set([...typed, ...withScripts([...typed])])) {
    const form = formOf(call, command, typed.has(call) ? command.includes("<<") : !!call.docs?.length);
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
  "playwright-test": "Playwright test run", "playwright-test-script": "Playwright test script",
};

const rowOf = (input: HookInput) => (typeof input.agent_type === "string" && NAME_RE.test(input.agent_type) ? input.agent_type : isMainSession(input) ? "main" : "unknown");

/** A project's own Playwright test run: not denied. The result carries the note for the agent (`reason`) and, as a notice, the flagged audit row. */
function noted(form: OutOfBandForm, input: HookInput): PolicyResult {
  return {
    decision: "default", notice: true, row: rowOf(input), cap: null, rule: `${OUT_OF_BAND_RULE}:${form}`,
    reason: "claude-manager: this Playwright test run is allowed and was logged. For ad-hoc browsing (looking at a page, a screenshot) " +
      `use \`${agentCli()} ${OPEN}\` instead of Playwright, agent-browser or Chrome directly.`,
  };
}

function refusal(form: OutOfBandForm, input: HookInput, command: string): PolicyResult {
  return {
    decision: "deny", row: rowOf(input), cap: null, rule: `${OUT_OF_BAND_RULE}:${form}`,
    reason: `claude-manager: ${FORM_TEXT[form]} opens a browser the owner cannot see, pause or replay. Use \`${command}\` instead: ` +
      `\`claude-manager browser\` keeps the owner's tile, the pause, the lock and the log. Open one with \`open\`, then \`snapshot\`, \`click <ref>\`, \`fill <ref> <text>\`; each prints what changed, so use \`wait --text <text>\` rather than repeating, and \`shot\` only as evidence. This attempt was logged.`,
  };
}

/**
 * For a Bash/Monitor/PowerShell call or a Playwright MCP tool that opens a browser outside `claude-manager browser`: the refusal
 * (ad-hoc browsing), or a notice-only result (a project's own Playwright test run: allowed, flagged, with a note); else null.
 */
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
  if (!hit) return null;
  return ALLOWED_FORMS.includes(hit.form) ? noted(hit.form, input) : refusal(hit.form, input, instead(hit.form, hit.call));
}
