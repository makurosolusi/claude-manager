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
// Limits, as for the other checks: an address or name built at run time, or a script file, is not seen; the host's own
// owner checks still hold. A worker's use of the host socket is already denied (`worker:answer-approval`).
// The channel's state folder (~/.claude-manager/telegram: the paired owner, button nonces) is not theirs to read or write
// by any tool either. Not seen: a walker started above it (`find ~`), a link made earlier, a path built at run time.

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const SHELLS = ["Bash", "Monitor", "PowerShell"];
const API_RE = /\/api\/telegram(?![\w-])/i;
const HTTP_CLIENTS = /^(?:curl|wget|https?|xh|xhs|iwr|irm|invoke-(?:webrequest|restmethod))$/i;
const RUNTIMES = /^(?:bun|deno|node|python[\d.]*|ruby|perl|php)$/i;
const FILE_TOOLS = ["Read", "Edit", "Write", "MultiEdit", "NotebookEdit", "Grep", "Glob"];
const PATH_FIELDS = ["file_path", "notebook_path", "path"];
const HOME_RE = /^(?:~|\$HOME|\$\{HOME\})(?=$|[\\/])/;
/** The folder named as written anywhere in a word: `…/.claude-manager/telegram`, `--db=~/.claude-manager/telegram/x`, code. */
const NAMED_RE = /(?:^|[\\/])\.claude-manager[\\/]+telegram(?:[\\/]|$|['"`)])/i;

/** True when `word` names the Telegram state folder or a file in it, as written or resolved against `cwd`. */
export function inTelegramState(word: string, cwd: string | undefined, home = process.env.HOME || homedir()): boolean {
  const w = word.replace(/^(?:[\w-]+=|-\w+:)(?=.)/, "").replace(HOME_RE, home);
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
  const name = baseName(argv[0] ?? "");
  if (HTTP_CLIENTS.test(name) && argv.some((w) => API_RE.test(w))) return true;
  if (RUNTIMES.test(name) && argv.some((w) => API_RE.test(w) && /[:('"`]/.test(w))) return true; // code, not a file path
  return touchesSecret(call) && raw.some((w) => HOST_ONLY_SECRETS.some((s) => w.includes(s)));
}

/** True when the tool call would drive the Telegram owner channel, touch its state folder or read its token. */
export function usesOwnerChannel(input: HookInput): boolean {
  const tool = typeof input.tool_name === "string" ? input.tool_name : "";
  const ti = isRecord(input.tool_input) ? input.tool_input : {};
  const cwd = typeof input.cwd === "string" && isAbsolute(input.cwd) ? input.cwd : undefined;
  if (SHELLS.includes(tool)) return typeof ti.command === "string" && shellCalls(ti.command, tool === "PowerShell" ? "ps" : "sh").some((c) => channelCall(c, cwd));
  if (FILE_TOOLS.includes(tool)) return [...PATH_FIELDS, ...(tool === "Glob" ? ["pattern"] : [])].some((k) => typeof ti[k] === "string" && inTelegramState(ti[k], cwd)); // Grep's pattern is a regex
  if (tool.startsWith("mcp__cm__")) return /telegram/i.test(tool) || (typeof ti.op === "string" && ti.op.startsWith("telegram."));
  return false;
}

/** The deny for `usesOwnerChannel`, on every protection level; nothing lifts it. */
export const ownerChannelDeny = (row: string): PolicyResult => ({
  decision: "deny", row, cap: null, rule: "agent:owner-channel",
  reason: "claude-manager: the Telegram owner channel and its bot token are the owner's alone; only the owner changes them, on the Settings page. Stop this step and report it to your manager or the owner.",
});
