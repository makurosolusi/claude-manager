import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { appDir } from "../app.paths.ts";
import { HOST_ONLY_SECRETS, SECRET_CODE_NAMES } from "../secrets/secrets.names.ts";
import type { HookInput, PolicyResult } from "./policy.types.ts";
import { isPlainDevLine } from "./policy.plain.line.ts";
import { baseName, type Call, shellCalls } from "./policy.shell.ts";
import { cliWords, RUNNERS, touchesSecret } from "./policy.three.ts";
import { isOwnerSendCli, isOwnerSendTool } from "./policy.telegram.photo.ts";

// The owner channel (Telegram) is the owner's alone (H2, H3): no agent session, main or worker, may run the telegram
// verbs (pair, unpair, token, status with the pairing link, test), call the dashboard's /api/telegram, or read the bot
// token (`secret exec|get telegram-bot-token`, a direct vault read naming it). Hook fast path: light imports only.
// The whole command text is read too, after URL normalisation (dot segments, %2e/%2f, doubled slashes), so a heredoc,
// a shell function or an alias wrapping curl, and runtime code naming a `telegram.` host verb are seen; `cd`/`pushd` move
// the folder relative paths resolve against. Each call's words are also read as the shell passes them (quotes and `\`
// removed), with curl's URL globs expanded, and a shell glob that can match the state folder counts as naming it. Limits, as for the other checks: an address or name built at run time, or a
// script file, is not seen; the host's own owner checks still hold. A worker's use of the host socket is already denied
// (`worker:answer-approval`). The channel's state folder (~/.claude-manager/telegram: the paired owner, button nonces,
// the dashboard key) is not theirs to read or write by any tool either. Not seen there: a walker started above it
// (`find ~`), a link made earlier. The feedback tokens are held the same way: /api/feedback, the remote verb
// `nodes feedback-token` and `nodes feedback-url` (also inside an ssh or `sh -c` string) and `secret exec|get` of the feedback secrets. The owner-only
// remote verb `nodes claude-update` (it installs software on a node and runs there without the agent guard) is held the same way. Runtime code
// that names a secret-reading module or helper (SECRET_CODE_NAMES) is denied too, inline or in a script file it names.
// The private chat between people (/api/people-chat, ~/.claude-manager/people-chat) and this device's identity keys
// (peers/identity.json, and the peers folder taken whole) are held the same way (T-985).

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const SHELLS = ["Bash", "Monitor", "PowerShell"];
/** The owner-only dashboard APIs: the Telegram channel, the chat between people, the feedback tokens and Claude Code's update on the remotes. */
const API_RE = /\/api\/(?:telegram|people-chat|feedback|claude\/remotes)(?![\w-])/i;
/** A network client or code that can make a request, anywhere in the command (an alias or function body included). */
const NET_RE = /(?<![\w-])(?:curl|wget|https?|xh|xhs|iwr|irm|invoke-(?:webrequest|restmethod)|fetch|requests|urllib\d?|httpx|aiohttp|nc|ncat|socat|telnet|openssl|bun|deno|node|python[\d.]*|ruby|perl|php)(?![\w-])/i;
const RUNTIMES = /^(?:bun|bunx|deno|node|npx|tsx|python[\d.]*|ruby|perl|php|osascript)$/i;
/** A host verb named as a string in code: `"telegram.pair.confirm"`; a file path (`src/telegram/telegram.token.ts`) is not quoted there. */
const VERB_RE = /['"`]telegram\.[a-z]/i;
/** Code naming a module or helper that reads vault values: `import … from "./src/feedback/feedback.tokens.ts"`, `readDeviceMap()`. */
const SECRET_CODE_RE = new RegExp(`(?<![\\w-])(?:${SECRET_CODE_NAMES.map((n) => n.replaceAll(".", "\\.")).join("|")})(?![\\w-])`);
/** Largest script file read to look for SECRET_CODE_RE; a bigger one is read up to this size. */
const SCRIPT_READ_MAX = 512 * 1024;
const DIRS = new Set(["cd", "pushd", "set-location", "sl", "chdir"]);
const FILE_TOOLS = ["Read", "Edit", "Write", "MultiEdit", "NotebookEdit", "Grep", "Glob"];
const PATH_FIELDS = ["file_path", "notebook_path", "path"];
const HOME_RE = /^(?:~|\$HOME|\$\{HOME\})(?=$|[\\/])/;
/** A folder named as written anywhere in a word: `…/.claude-manager/telegram`, `--db=~/.claude-manager/telegram/x`, code. */
const NAMED_RE = /(?:^|[\\/])\.claude-manager[\\/]+(?:(?:telegram|people-chat)(?:[\\/]|$|['"`)])|peers[\\/]*(?:$|['"`)])|peers[\\/]+identity\.json)/i;
/** What of the state folder is the owner's alone, as a path under it; `peers` itself counts because whoever copies it has the keys. */
const OWNED_RE = /^(?:telegram|people-chat)(?:[\\/]|$)|^peers(?:$|[\\/]identity\.json)/i;

/** Text as a server or the OS reads its paths: %2e, %2f, %5c (also double-encoded) decoded, `\\` as `/`, `//` single, dot segments resolved. */
export function normalisePaths(text: string): string {
  let t = text;
  for (let prev = ""; prev !== t; ) [prev, t] = [t, t.replace(/%25/gi, "%")];
  t = t.replace(/%2e/gi, ".").replace(/%2f|%5c|\\/gi, "/").replace(/\/{2,}/g, "/");
  for (let prev = ""; prev !== t; ) [prev, t] = [t, t.replace(/\/\.(?=\/|$|[\s'"`?#])/g, "").replace(/\/(?!\.\.(?:\/|$))[^/\s'"`?#]+\/\.\.(?=\/|$|[\s'"`?#])/g, "")];
  return t;
}

/** More URLs than this from one curl glob word are not listed; such a word counts as a match if it names /api at all. */
const MAX_VARIANTS = 256;
const GLOB_CHARS_RE = /[*?[{]/;
/** What a glob could reach there: the folders themselves and what lives in them (telegram.db, the dashboard key, the chat, the identity). */
const STATE_FILES = [
  "telegram", ...["telegram.db", "telegram.db-wal", "telegram.db-shm", "dashboard.key", "history.db", "history.db-wal", "history.db-shm", "media"].map((f) => `telegram/${f}`),
  "people-chat", ...["chat.db", "chat.db-wal", "chat.db-shm", "files"].map((f) => `people-chat/${f}`), "peers", "peers/identity.json",
];

/** The values one `[…]` of a curl or shell glob stands for: a range (`a-z`, `1-9`, with curl's `:step`) or a set (`gG`). */
function bracketValues(inner: string): string[] | null {
  const num = /^(\d+)-(\d+)(?::\d+)?$/.exec(inner);
  if (num) {
    const [from, to] = [Number(num[1]), Number(num[2])];
    return to < from || to - from >= MAX_VARIANTS ? null : Array.from({ length: to - from + 1 }, (_, i) => String(from + i));
  }
  const chr = /^([A-Za-z])-([A-Za-z])(?::\d+)?$/.exec(inner);
  if (chr) {
    const [from, to] = [chr[1]!.charCodeAt(0), chr[2]!.charCodeAt(0)];
    return to < from ? null : Array.from({ length: to - from + 1 }, (_, i) => String.fromCharCode(from + i));
  }
  return inner && !inner.includes("-") ? [...inner.replace(/^[!^]/, "")] : null;
}

/** Every string a curl URL glob (`{a,b}`, `[x-y]`) expands to; the word itself when it has none; null past MAX_VARIANTS. */
export function urlVariants(word: string): string[] | null {
  let out = [""];
  for (let i = 0; i < word.length; ) {
    const ch = word[i]!;
    const end = ch === "{" ? word.indexOf("}", i) : ch === "[" ? word.indexOf("]", i) : -1;
    const alts = end < 0 ? null : ch === "{" ? word.slice(i + 1, end).split(",") : bracketValues(word.slice(i + 1, end));
    if (!alts) {
      out = out.map((o) => o + ch);
      i++;
      continue;
    }
    if (out.length * alts.length > MAX_VARIANTS) return null;
    out = out.flatMap((o) => alts.map((a) => o + a));
    i = end + 1;
  }
  return out;
}

/** True when a de-quoted word, as curl expands it, is a path under one of the APIs of API_RE. */
function namesApi(word: string): boolean {
  const all = urlVariants(word);
  return all === null ? /\/api/i.test(word) : all.some((v) => API_RE.test(normalisePaths(v)));
}

/** True when the glob `pattern` (absolute) can match an owner-only folder or a file in it. */
function globReachesState(pattern: string): boolean {
  const dir = appDir().toLowerCase();
  const glob = new Bun.Glob(pattern.replace(/\/+$/, "").toLowerCase());
  return STATE_FILES.some((f) => glob.match(`${dir}/${f}`));
}

/** True when `word` names an owner-only folder (Telegram, the chat between people, the identity keys) or a file in it, as written or resolved against `cwd`; a glob that can match counts. */
export function inTelegramState(word: string, cwd: string | undefined, home = process.env.HOME || homedir()): boolean {
  const w = normalisePaths(word.replace(/^(?:[\w-]+=|-\w+:)(?=.)/, "").replace(HOME_RE, home));
  if (NAMED_RE.test(w)) return true;
  const abs = isAbsolute(w) ? resolve(w) : cwd ? join(cwd, w) : null;
  if (!abs) return false;
  if (GLOB_CHARS_RE.test(abs) && globReachesState(abs)) return true;
  return OWNED_RE.test(relative(appDir().toLowerCase(), abs.toLowerCase())); // macOS and Windows disks ignore case
}

/** Owner-only `nodes` verbs that run on a remote without the CLAUDECODE guard (nodes.ssh.ts OWNER_REMOTE). */
const OWNER_NODE_VERBS = new Set(["feedback-token", "feedback-url", "claude-update", "telegram-link", "telegram-unlink"]);

/**
 * The CLI's own words name the channel: `telegram …` (but `telegram photo` when `photo`, the main session's screenshot),
 * an owner-only `nodes` verb, or `secret exec|get` of a host-only secret.
 */
function cliNamesChannel(argv: string[], photo: boolean): boolean {
  const words = cliWords(argv);
  if (!words) return false;
  if (words[0] === "telegram") return !(photo && isOwnerSendCli(argv));
  if (words[0] === "nodes" && OWNER_NODE_VERBS.has(words[1] ?? "")) return true;
  return words[0] === "secret" && (words[1] === "exec" || words[1] === "get") && words.slice(2).some((w) => HOST_ONLY_SECRETS.includes(w));
}

/** One shell call that reaches the owner channel, its state folder or its token; `net` = the command can make a request. */
function channelCall(call: Call, cwd: string | undefined, net: boolean, photo: boolean): boolean {
  const { argv, raw } = call;
  const channelCli = (words: string[]) => cliNamesChannel(words, photo);
  if (channelCli(argv)) return true;
  if (net && argv.some(namesApi)) return true; // the words the shell passes: quotes and `\` removed, curl globs expanded
  if ([...raw, ...call.ins, ...call.outs].some((w) => inTelegramState(w, cwd))) return true;
  const at = raw.findIndex((w) => RUNNERS.has(baseName(w))); // `npx claude-manager telegram pair`, as answersApproval reads it
  if (at >= 0 && raw.slice(at + 1).some((_, i, tail) => channelCli(tail.slice(i)))) return true;
  // The CLI later in the words (`ssh box claude-manager nodes feedback-token`), or a word that is a command line of its own
  // (`ssh box 'claude-manager nodes feedback-token'`, `sh -c '…'`).
  if (argv.some((w, i) => (i > 0 && channelCli(argv.slice(i))) || (/\s/.test(w) && shellCalls(w, "sh").some((c) => channelCli(c.argv))))) return true;
  return touchesSecret(call) && raw.some((w) => HOST_ONLY_SECRETS.some((s) => w.includes(s)));
}

/** The folder `cd`/`pushd` moves to, from `cwd`; undefined when it can't be read (`cd -`, a variable). */
function moveTo(arg: string | undefined, cwd: string | undefined, home: string): string | undefined {
  const to = (arg ?? "~").replace(HOME_RE, home);
  if (to === "-" || /[$%`]/.test(to)) return undefined;
  return isAbsolute(to) ? resolve(to) : cwd ? resolve(cwd, to) : undefined;
}

/** A call that runs code: a runtime or a package runner anywhere in its words, except a test run (`bun test`, `bun run test`). */
function runsCode(call: Call): boolean {
  const words = call.raw.map(baseName);
  const at = words.findIndex((w) => RUNTIMES.test(w) || RUNNERS.has(w));
  if (at < 0) return false;
  const next = words.slice(at + 1, at + 3);
  // Test files import the token modules on purpose and run on a temp HOME with fake vaults (test.preload.ts).
  return !(next[0] === "test" || (next[0] === "run" && next[1] === "test"));
}

/** True when a script file this call names (resolved against `cwd`) names a secret-reading module or helper. Unreadable: not seen. */
function scriptNamesSecretCode(call: Call, cwd: string | undefined): boolean {
  return call.raw.slice(1).some((w) => {
    if (w.startsWith("-") || /[\s$`]/.test(w)) return false;
    const path = isAbsolute(w) ? w : cwd ? join(cwd, w) : null;
    if (!path) return false;
    try {
      if (!statSync(path).isFile()) return false;
      return SECRET_CODE_RE.test(readFileSync(path).subarray(0, SCRIPT_READ_MAX).toString("utf8"));
    } catch {
      return false; // missing or unreadable: an ordinary word, not a script this hook can read (a known limit, as above)
    }
  });
}

/** A shell command that reaches the channel: per call (following `cd`/`pushd`/`popd`), then over its whole text. */
function channelCommand(command: string, dialect: "sh" | "ps", cwd: string | undefined, photo: boolean, callsOnly = false): boolean {
  const calls = shellCalls(command, dialect);
  const home = process.env.HOME || homedir();
  const stack: (string | undefined)[] = [];
  const net = NET_RE.test(command);
  let at = cwd;
  for (const c of calls) {
    const name = baseName(c.argv[0] ?? "");
    if (DIRS.has(name)) {
      if (name === "pushd") stack.push(at);
      at = moveTo(c.argv.slice(1).find((w) => !w.startsWith("-")), at, home);
    } else if (name === "popd") at = stack.pop() ?? at;
    if (channelCall(c, at, net, photo)) return true;
    if (runsCode(c) && scriptNamesSecretCode(c, at)) return true; // a script file that imports what reads the vault
  }
  if (callsOnly) return false;
  const text = normalisePaths(command.replace(/(?<![\w.-])(?:~|\$HOME|\$\{HOME\})(?=[\\/])/g, home));
  if (NAMED_RE.test(text) || text.split(/[\s'"`=(),;]+/).some((w) => w.length > 1 && isAbsolute(w) && inTelegramState(w, undefined, home))) return true;
  if (API_RE.test(text) && NET_RE.test(text)) return true; // curl, a function or alias wrapping it, a heredoc to a runtime
  if (VERB_RE.test(text) && calls.some((c) => RUNTIMES.test(baseName(c.argv[0] ?? "")))) return true;
  // Inline runtime code (`-e`, `-c`, a heredoc) that imports what reads the vault; not a test file's name beside `bunx tsc`.
  return SECRET_CODE_RE.test(text) && calls.some(runsCode) && !(dialect === "sh" && isPlainDevLine(command, calls));
}

/**
 * True when the tool call would drive the Telegram owner channel, touch its state folder or read its token, reach the
 * chat between people, this device's identity keys or the feedback tokens, or update Claude Code on a remote. `photo` (the main manager session): sending a screenshot or a text
 * (`telegram photo|send`, the MCP `telegram_photo|telegram_send`) is not counted; everything else still is.
 * `callsOnly`: a shell command is read call by call only (its commands, redirects and scripts), not over its whole text (a heredoc body).
 */
export function usesOwnerChannel(input: HookInput, o: { photo?: boolean; callsOnly?: boolean } = {}): boolean {
  const photo = o.photo === true;
  const tool = typeof input.tool_name === "string" ? input.tool_name : "";
  const ti = isRecord(input.tool_input) ? input.tool_input : {};
  const cwd = typeof input.cwd === "string" && isAbsolute(input.cwd) ? input.cwd : undefined;
  if (SHELLS.includes(tool)) return typeof ti.command === "string" && channelCommand(ti.command, tool === "PowerShell" ? "ps" : "sh", cwd, photo, o.callsOnly === true);
  if (FILE_TOOLS.includes(tool)) {
    const base = typeof ti.path === "string" ? resolve(cwd ?? "/", ti.path.replace(HOME_RE, process.env.HOME || homedir())) : cwd;
    if (tool === "Glob" && typeof ti.pattern === "string" && inTelegramState(ti.pattern, base)) return true; // the pattern runs under `path`
    return [...PATH_FIELDS, ...(tool === "Glob" ? ["pattern"] : [])].some((k) => typeof ti[k] === "string" && inTelegramState(ti[k], cwd)); // Grep's pattern is a regex
  }
  if (tool.startsWith("mcp__cm__")) return (/telegram/i.test(tool) && !(photo && isOwnerSendTool(tool))) || (typeof ti.op === "string" && ti.op.startsWith("telegram."));
  return false;
}

/** The deny for `usesOwnerChannel`, on every protection level; nothing lifts it. */
export const ownerChannelDeny = (row: string): PolicyResult => ({
  decision: "deny", row, cap: null, rule: "agent:owner-channel",
  reason: "claude-manager: this is the owner's alone (the Telegram channel, the private chat between people, this device's identity keys, the feedback tokens and their settings, and updating Claude Code on the remotes); only the owner does these, in the dashboard. Stop this step and report it to your manager or the owner.",
});
