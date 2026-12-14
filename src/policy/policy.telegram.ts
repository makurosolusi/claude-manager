import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { appDir } from "../app.paths.ts";
import { HOST_ONLY_SECRETS } from "../secrets/secrets.names.ts";
import type { HookInput, PolicyResult } from "./policy.types.ts";
import { baseName, type Call, shellCalls } from "./policy.shell.ts";
import { cliWords, RUNNERS, touchesSecret } from "./policy.three.ts";

// The owner channel (Telegram) is the owner's alone (H2, H3): no agent session, main or worker, may run the telegram
// verbs (pair, unpair, token, status with the pairing link, test), call the dashboard's /api/telegram, or read the bot
// token (`secret exec|get telegram-bot-token`, a direct vault read naming it). Hook fast path: light imports only.
// The whole command text is read too, after URL normalisation (dot segments, %2e/%2f, doubled slashes), so a heredoc,
// a shell function or an alias wrapping curl, and runtime code naming a `telegram.` host verb are seen; `cd`/`pushd` move
// the folder relative paths resolve against. Limits, as for the other checks: an address or name built at run time, or a
// script file, is not seen; the host's own owner checks still hold. A worker's use of the host socket is already denied
// (`worker:answer-approval`). The channel's state folder (~/.claude-manager/telegram: the paired owner, button nonces,
// the dashboard key) is not theirs to read or write by any tool either. Not seen there: a walker started above it
// (`find ~`), a link made earlier.

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const SHELLS = ["Bash", "Monitor", "PowerShell"];
const API_RE = /\/api\/telegram(?![\w-])/i;
/** A network client or code that can make a request, anywhere in the command (an alias or function body included). */
const NET_RE = /(?<![\w-])(?:curl|wget|https?|xh|xhs|iwr|irm|invoke-(?:webrequest|restmethod)|fetch|requests|urllib\d?|httpx|aiohttp|nc|ncat|socat|telnet|openssl|bun|deno|node|python[\d.]*|ruby|perl|php)(?![\w-])/i;
const RUNTIMES = /^(?:bun|bunx|deno|node|npx|tsx|python[\d.]*|ruby|perl|php|osascript)$/i;
/** A host verb named as a string in code: `"telegram.pair.confirm"`; a file path (`src/telegram/telegram.token.ts`) is not quoted there. */
const VERB_RE = /['"`]telegram\.[a-z]/i;
const DIRS = new Set(["cd", "pushd", "set-location", "sl", "chdir"]);
const FILE_TOOLS = ["Read", "Edit", "Write", "MultiEdit", "NotebookEdit", "Grep", "Glob"];
const PATH_FIELDS = ["file_path", "notebook_path", "path"];
const HOME_RE = /^(?:~|\$HOME|\$\{HOME\})(?=$|[\\/])/;
/** The folder named as written anywhere in a word: `…/.claude-manager/telegram`, `--db=~/.claude-manager/telegram/x`, code. */
const NAMED_RE = /(?:^|[\\/])\.claude-manager[\\/]+telegram(?:[\\/]|$|['"`)])/i;

/** Text as a server or the OS reads its paths: %2e, %2f, %5c (also double-encoded) decoded, `\\` as `/`, `//` single, dot segments resolved. */
export function normalisePaths(text: string): string {
  let t = text;
  for (let prev = ""; prev !== t; ) [prev, t] = [t, t.replace(/%25/gi, "%")];
  t = t.replace(/%2e/gi, ".").replace(/%2f|%5c|\\/gi, "/").replace(/\/{2,}/g, "/");
  for (let prev = ""; prev !== t; ) [prev, t] = [t, t.replace(/\/\.(?=\/|$|[\s'"`?#])/g, "").replace(/\/(?!\.\.(?:\/|$))[^/\s'"`?#]+\/\.\.(?=\/|$|[\s'"`?#])/g, "")];
  return t;
}

/** True when `word` names the Telegram state folder or a file in it, as written or resolved against `cwd`. */
export function inTelegramState(word: string, cwd: string | undefined, home = process.env.HOME || homedir()): boolean {
  const w = normalisePaths(word.replace(/^(?:[\w-]+=|-\w+:)(?=.)/, "").replace(HOME_RE, home));
  if (NAMED_RE.test(w)) return true;
  const abs = isAbsolute(w) ? resolve(w) : cwd ? join(cwd, w) : null;
  if (!abs) return false;
  const rel = relative(join(appDir(), "telegram").toLowerCase(), abs.toLowerCase()); // macOS and Windows disks ignore case
  return !rel.startsWith("..") && !isAbsolute(rel);
}

/** The CLI's own words name the channel: `telegram …`, or `secret exec|get` of a host-only secret. */
function channelCli(argv: string[]): boolean {
  const words = cliWords(argv);
  if (!words) return false;
  if (words[0] === "telegram") return true;
  return words[0] === "secret" && (words[1] === "exec" || words[1] === "get") && words.slice(2).some((w) => HOST_ONLY_SECRETS.includes(w));
}

/** One shell call that reaches the owner channel, its state folder or its token. */
function channelCall(call: Call, cwd: string | undefined): boolean {
  const { argv, raw } = call;
  if (channelCli(argv)) return true;
  if ([...raw, ...call.ins, ...call.outs].some((w) => inTelegramState(w, cwd))) return true;
  const at = raw.findIndex((w) => RUNNERS.has(baseName(w))); // `npx claude-manager telegram pair`, as answersApproval reads it
  if (at >= 0 && raw.slice(at + 1).some((_, i, tail) => channelCli(tail.slice(i)))) return true;
  return touchesSecret(call) && raw.some((w) => HOST_ONLY_SECRETS.some((s) => w.includes(s)));
}

/** The folder `cd`/`pushd` moves to, from `cwd`; undefined when it can't be read (`cd -`, a variable). */
function moveTo(arg: string | undefined, cwd: string | undefined, home: string): string | undefined {
  const to = (arg ?? "~").replace(HOME_RE, home);
  if (to === "-" || /[$%`]/.test(to)) return undefined;
  return isAbsolute(to) ? resolve(to) : cwd ? resolve(cwd, to) : undefined;
}

/** A shell command that reaches the channel: per call (following `cd`/`pushd`/`popd`), then over its whole text. */
function channelCommand(command: string, dialect: "sh" | "ps", cwd: string | undefined): boolean {
  const calls = shellCalls(command, dialect);
  const home = process.env.HOME || homedir();
  const stack: (string | undefined)[] = [];
  let at = cwd;
  for (const c of calls) {
    const name = baseName(c.argv[0] ?? "");
    if (DIRS.has(name)) {
      if (name === "pushd") stack.push(at);
      at = moveTo(c.argv.slice(1).find((w) => !w.startsWith("-")), at, home);
    } else if (name === "popd") at = stack.pop() ?? at;
    if (channelCall(c, at)) return true;
  }
  const text = normalisePaths(command.replace(/(?<![\w.-])(?:~|\$HOME|\$\{HOME\})(?=[\\/])/g, home));
  if (NAMED_RE.test(text) || text.split(/[\s'"`=(),;]+/).some((w) => w.length > 1 && isAbsolute(w) && inTelegramState(w, undefined, home))) return true;
  if (API_RE.test(text) && NET_RE.test(text)) return true; // curl, a function or alias wrapping it, a heredoc to a runtime
  return VERB_RE.test(text) && calls.some((c) => RUNTIMES.test(baseName(c.argv[0] ?? "")));
}

/** True when the tool call would drive the Telegram owner channel, touch its state folder or read its token. */
export function usesOwnerChannel(input: HookInput): boolean {
  const tool = typeof input.tool_name === "string" ? input.tool_name : "";
  const ti = isRecord(input.tool_input) ? input.tool_input : {};
  const cwd = typeof input.cwd === "string" && isAbsolute(input.cwd) ? input.cwd : undefined;
  if (SHELLS.includes(tool)) return typeof ti.command === "string" && channelCommand(ti.command, tool === "PowerShell" ? "ps" : "sh", cwd);
  if (FILE_TOOLS.includes(tool)) return [...PATH_FIELDS, ...(tool === "Glob" ? ["pattern"] : [])].some((k) => typeof ti[k] === "string" && inTelegramState(ti[k], cwd)); // Grep's pattern is a regex
  if (tool.startsWith("mcp__cm__")) return /telegram/i.test(tool) || (typeof ti.op === "string" && ti.op.startsWith("telegram."));
  return false;
}

/** The deny for `usesOwnerChannel`, on every protection level; nothing lifts it. */
export const ownerChannelDeny = (row: string): PolicyResult => ({
  decision: "deny", row, cap: null, rule: "agent:owner-channel",
  reason: "claude-manager: the Telegram owner channel and its bot token are the owner's alone; only the owner changes them, on the Settings page. Stop this step and report it to your manager or the owner.",
});
