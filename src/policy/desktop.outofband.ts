import { normalize } from "node:path";
import { isMainSession } from "./policy.eval.ts";
import { baseName, CODE_FLAG, INTERPRETERS, runsStdin, shellCalls, withScripts, type Call } from "./policy.shell.ts";
import type { HookInput, PolicyResult } from "./policy.types.ts";

// PreToolUse: an agent that uses the Mac outside `claude-manager desktop` (cliclick, System Events, screencapture, another
// driver, the helper's socket or app, its permissions or services, its state folder) skips the rules that ask the owner. Agents only: the
// owner's own shell has no hook. Hook fast path: no spawn, no network; a command without a marker word is not parsed.
// ponytail: a seat belt like browser.outofband.ts: a script file on disk is not read.

export const DESKTOP_OUT_OF_BAND_RULE = "desktop:outofband";
export const DESKTOP_REFUSAL = "Use claude-manager desktop: it asks the owner before anything risky.";
export type DesktopForm = "cliclick" | "system-events" | "screencapture" | "driver" | "tccutil" | "launchctl" | "helper";

const SHELL_TOOLS: readonly string[] = ["Bash", "Monitor", "PowerShell"];
const MARKERS = /cliclick|system\s*\\?\s*events|systemevents|screencapture|cua-driver|peekaboo|tccutil|launchctl|helper\.sock|claude-manager(?:\.desktop|\/desktop|\/claude-manager\.app)|desktop\/(?:stopped|note\.json|seen)/i;
/** Desktop's own folder (Stop, the note, the pictures), also named from inside ~/.claude-manager. */
const STATE = /\.claude-manager\/desktop(?![\w.-])|(?:^|[/=:])desktop\/(?:stopped|note\.json|seen)(?![\w.-])/i;
const STATE_DIR = /(?:^|\/)\.claude-manager\/desktop\//i;
const FILE_TOOLS: readonly string[] = ["Write", "Edit", "MultiEdit", "NotebookEdit"];
const DRIVER_RE = /^(?:cua-driver|peekaboo)(?:-[\w.]+)?(?:@[\w.^~-]+)?$/i;
const PROGRAMS: Record<string, DesktopForm> = { cliclick: "cliclick", screencapture: "screencapture", tccutil: "tccutil" };
const SYSTEM_EVENTS = /system\s*\\?\s*events|systemevents/i;
const LABELS = /dev\.claude-manager\.(?:desktop|dashboard)(?![\w-])/;
const HELPER = /(?:^|[/=:])helper\.sock$|desktop\/helper\.sock|claude-manager\/claude-manager\.app|com\.makuro\.claude-manager\.desktop/i;
const CODE_MARKERS = /\b(?:cliclick|screencapture|tccutil|cua-driver|peekaboo)\b|system\s*events|helper\.sock|claude-manager\/claude-manager\.app|claude-manager\/desktop(?![\w.-])|\bdesktop\/(?:stopped|note\.json|seen)\b/i;
const MCP_RE = /^mcp__[a-z0-9_-]*(?:cua[-_]driver|peekaboo)/i;
const NAME_RE = /^[A-Za-z0-9_.:-]{1,64}$/;

/** Their words are text to search or print: they cannot connect to the socket or start the app. */
const TEXT_ONLY: ReadonlySet<string> = new Set(["git", "grep", "rg", "echo", "printf"]);
/** A path or id, not prose: a quoted commit message that only mentions one has spaces around it. */
const namesHelper = (w: string) => !/\s/.test(w) && (HELPER.test(w) || STATE.test(w));

/** The code an interpreter is given on its command line or stdin. */
function inlineCode(call: Call): string {
  const [head = "", ...args] = call.argv;
  if (!INTERPRETERS.test(baseName(head))) return "";
  const at = args.findIndex((w) => CODE_FLAG.test(w));
  const given = at >= 0 ? (args[at + 1] ?? "") : "";
  return runsStdin(call) ? [given, ...(call.docs ?? []).map((d) => d.text)].join("\n") : given;
}

function formOf(call: Call, command: string): DesktopForm | null {
  const [head = "", ...args] = call.argv;
  const name = baseName(head);
  if (Object.hasOwn(PROGRAMS, name)) return PROGRAMS[name]!;
  // `npx @steipete/peekaboo`: the scope is a folder to baseName, so the program is the last part.
  if (DRIVER_RE.test(name) || (name === "open" && args.some((w) => /peekaboo|cua-?driver/i.test(w)))) return "driver";
  if (name === "osascript") {
    // With no script on the command line it reads a pipe, so the text of the whole command counts.
    const piped = !args.some((w) => w === "-e" || !w.startsWith("-"));
    const script = [...args, ...(call.docs ?? []).map((d) => d.text), ...(piped ? [command] : [])].join("\n");
    if (SYSTEM_EVENTS.test(script)) return "system-events";
  }
  if (name === "launchctl" && args.some((w) => LABELS.test(w))) return "launchctl";
  const words = TEXT_ONLY.has(name) ? [] : [head, ...args];
  if ([...words, ...call.ins, ...call.outs].some(namesHelper)) return "helper";
  return CODE_MARKERS.test(inlineCode(call)) ? "helper" : null;
}

/** The first way around `claude-manager desktop` in a shell command, or null. */
export function desktopFormIn(command: string, dialect: "sh" | "ps" = "sh"): DesktopForm | null {
  if (!MARKERS.test(command)) return null;
  for (const call of withScripts(shellCalls(command, dialect))) {
    const form = formOf(call, command);
    if (form) return form;
  }
  return null;
}

const rowOf = (input: HookInput) => (typeof input.agent_type === "string" && NAME_RE.test(input.agent_type) ? input.agent_type : isMainSession(input) ? "main" : "unknown");

/** A file tool that writes into Desktop's state folder; reading stays free. */
function writesState(tool: string, input: unknown): boolean {
  if (!FILE_TOOLS.includes(tool)) return false;
  const { file_path, notebook_path } = (input ?? {}) as { file_path?: unknown; notebook_path?: unknown };
  return [file_path, notebook_path].some((p) => typeof p === "string" && STATE_DIR.test(normalize(p)));
}

/** The refusal for an agent's shell call, file write or driver tool that goes around the desktop rules, else null. */
export function desktopOutOfBandResult(input: HookInput): PolicyResult | null {
  const tool = typeof input.tool_name === "string" ? input.tool_name : "";
  let form: DesktopForm | null = MCP_RE.test(tool) ? "driver" : writesState(tool, input.tool_input) ? "helper" : null;
  if (!form && SHELL_TOOLS.includes(tool)) {
    const command = (input.tool_input as { command?: unknown } | undefined)?.command;
    if (typeof command === "string") form = desktopFormIn(command, tool === "PowerShell" ? "ps" : "sh");
  }
  return form ? { decision: "deny", row: rowOf(input), cap: null, rule: `${DESKTOP_OUT_OF_BAND_RULE}:${form}`, reason: DESKTOP_REFUSAL } : null;
}
