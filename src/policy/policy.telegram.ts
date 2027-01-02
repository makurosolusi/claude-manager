import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { appDir } from "../app.paths.ts";
import { HOST_ONLY_SECRETS } from "../secrets/secrets.names.ts";
import type { HookInput, PolicyResult } from "./policy.types.ts";
import { callRunsSecret, lineRunsSecret, RUNTIMES } from "./policy.runs.secret.ts";
import { baseName, type Call, scripted, type ScriptedCall, shellCalls, withScripts } from "./policy.shell.ts";
import { cliTails, cliWords, RUNNERS, touchesSecret } from "./policy.three.ts";
import { isVaultPath } from "./policy.vault.ts";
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
// that names a secret-reading module or helper (SECRET_CODE_NAMES) is denied too, inline or in a script file it names (policy.runs.secret.ts).
// The private chat between people (/api/people-chat, ~/.claude-manager/people-chat) and this device's identity keys
// (peers/identity.json, and the peers folder taken whole) are held the same way (T-985).

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const SHELLS = ["Bash", "Monitor", "PowerShell"];
/**
 * One path segment as written in a command or code: braces (up to 200 characters, quotes included: `{s["id"]}`) or a lone `{` count.
 * The three alternatives never start the same way, so matching stays linear.
 */
const SEGMENT = String.raw`(?:[^/\s'"\x60?#{]|\{[^/{}]{0,200}\}|\{(?![^/{}]{0,200}\}))+`;
/**
 * The owner-only dashboard APIs: the Telegram channel, the chat between people, the feedback tokens, Claude Code's update on the remotes, the owner's word on a shared tool,
 * the owner's permission for Hands-free (what agents ask first, Allow again, his answer to a question; `callerOfRequest` can't tell an agent's own HTTP call from his page)
 * and the browser questions put to them (a site's permission question, a profile's remembered answers, a held action's yes or no; one path segment for the session or profile).
 * Not seen: a route put together at run time, or one named in a script file.
 */
const API_RE = new RegExp(
  `/api/(?:telegram|people-chat|feedback|claude/remotes|tools/toolbox/act|desktop/(?:choose|allow|answer)|browser/(?:sessions/${SEGMENT}/(?:permission|gate)|profiles/${SEGMENT}/permissions))(?![\\w-])`,
  "i",
);
/** A network client or code that can make a request, anywhere in the command (an alias or function body included). */
const NET_RE = /(?<![\w-])(?:curl|wget|https?|xh|xhs|iwr|irm|invoke-(?:webrequest|restmethod)|fetch|requests|urllib\d?|httpx|aiohttp|nc|ncat|socat|telnet|openssl|bun|deno|node|python[\d.]*|ruby|perl|php)(?![\w-])/i;
/** A host verb named as a string in code: `"telegram.pair.confirm"`; a file path (`src/telegram/telegram.token.ts`) is not quoted there. */
const VERB_RE = /['"`](?:telegram\.[a-z]|tools\.owner(?![\w-]))/i;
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
  "ideas", ...["ideas.db", "ideas.db-wal", "ideas.db-shm", "pictures"].map((f) => `ideas/${f}`),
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
  // The word itself too: in code, braces hold an expression that curl's expansion would take apart.
  return all === null ? /\/api/i.test(word) : [word, ...all].some((v) => API_RE.test(normalisePaths(v)));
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
 * The CLI's own words (`cliWords`) name the channel: `telegram …` (but `telegram photo` when `photo`, the main session's screenshot),
 * an owner-only `nodes` verb, or `secret exec|get` of a host-only secret.
 */
function cliNamesChannel(words: string[] | null, photo: boolean): boolean {
  if (!words) return false;
  if (words[0] === "telegram") return !(photo && isOwnerSendCli(words));
  if (words[0] === "nodes" && OWNER_NODE_VERBS.has(words[1] ?? "")) return true;
  return words[0] === "secret" && (words[1] === "exec" || words[1] === "get") && words.slice(2).some((w) => HOST_ONLY_SECRETS.includes(w));
}

/** One shell call that reaches the owner channel, its state folder or its token; `net` = the command can make a request. */
function channelCall(call: Call, cwd: string | undefined, net: boolean, photo: boolean): boolean {
  const { argv, raw } = call;
  const channelCli = (words: string[] | null) => cliNamesChannel(words, photo);
  // The CLI itself, or later in the words (`ssh box claude-manager nodes feedback-token`).
  if (cliTails(argv).some(channelCli)) return true;
  if (net && argv.some(namesApi)) return true; // the words the shell passes: quotes and `\` removed, curl globs expanded
  if ([...raw, ...call.ins, ...call.outs].some((w) => inTelegramState(w, cwd))) return true;
  const at = raw.findIndex((w) => RUNNERS.has(baseName(w))); // `npx claude-manager telegram pair`, as answersApproval reads it
  if (at >= 0 && cliTails(raw.slice(at + 1)).some(channelCli)) return true;
  // A word that is a command line of its own (`ssh box 'claude-manager nodes feedback-token'`, `sh -c '…'`).
  if (argv.some((w) => /\s/.test(w) && shellCalls(w, "sh").some((c) => channelCli(cliWords(c.argv))))) return true;
  // `raw` too: a path kept in a variable first (`F=~/.claude-manager/secrets/x; jq . "$F"`) is only in the assignment.
  return [...raw, ...call.ins, ...call.outs].some((w) => HOST_ONLY_SECRETS.some((s) => w.includes(s))) && (touchesSecret(call) || raw.some((w) => isVaultPath(w)));
}

/** The folder `cd`/`pushd` moves to, from `cwd`; undefined when it can't be read (`cd -`, a variable). */
function moveTo(arg: string | undefined, cwd: string | undefined, home: string): string | undefined {
  const to = (arg ?? "~").replace(HOME_RE, home);
  if (to === "-" || /[$%`]/.test(to)) return undefined;
  return isAbsolute(to) ? resolve(to) : cwd ? resolve(cwd, to) : undefined;
}

/** Each call with the folder it runs in, following `cd`/`pushd`/`popd` from `cwd`. */
export function* callsAt(calls: Call[], cwd: string | undefined, home: string): Generator<[Call, string | undefined]> {
  const stack: (string | undefined)[] = [];
  let at = cwd;
  for (const c of calls) {
    const name = baseName(c.argv[0] ?? "");
    if (DIRS.has(name)) {
      if (name === "pushd") stack.push(at);
      at = moveTo(c.argv.slice(1).find((w) => !w.startsWith("-")), at, home);
    } else if (name === "popd") at = stack.pop() ?? at;
    yield [c, at];
  }
}

/** A shell, or what hands text to one, as any word of a call (`env bash`, `xargs sh -c`, `docker exec x sh`). */
const SHELL_WORDS = new Set(["sh", "bash", "rbash", "zsh", "dash", "ash", "ksh", "mksh", "fish", "csh", "tcsh", "pwsh", "powershell", "cmd", "ssh", "sudo", "doas", "su"]);
/** The same, only as the command itself: elsewhere these are ordinary words (`git add .`). */
const SHELL_HEADS = new Set([".", "source", "parallel", "at", "batch", "make", "gmake"]);
/** The parser replaces an `eval` by its script, so it is looked for in the text. */
const EVAL_RE = /(?<![\w-])(?:eval|iex|invoke-expression)(?![\w-])/i;

/**
 * A command that may run a heredoc's text as shell: it has a shell anywhere, a program whose name can't be read (`$X`, a glob), or runs a
 * file that another of its calls names (`cat > x.sh; ./x.sh`). In doubt, true. Not seen: code for python, node or bun that starts a shell.
 */
function mayRunText(command: string, calls: Call[]): boolean {
  if (EVAL_RE.test(command)) return true;
  if (calls.some((c) => c.raw.some((w) => w.split(/[\s='"`;|&()]+/).some((p) => SHELL_WORDS.has(baseName(p)))))) return true;
  // One pass each (a hook that runs out of time decides nothing): the words that may name a file, and what each variable is set to.
  const files = new Set<string>();
  const vars = new Map<string, Set<string>>();
  for (const c of calls) {
    for (const w of [...c.argv.slice(1), ...c.outs]) files.add(baseName(w));
    for (const w of c.raw) {
      const [, name, value] = /^(\w+)=([^]*)$/.exec(w) ?? [];
      if (name !== undefined && value !== undefined) vars.set(name, (vars.get(name) ?? new Set()).add(value));
    }
  }
  const runs = (p: string) => SHELL_HEADS.has(baseName(p)) || /[$*?{]|\[[^\]]+\]/.test(p) || (p !== "" && files.has(baseName(p)));
  return [...new Set(calls.map((c) => c.argv[0] ?? ""))].some((head) => {
    const values = vars.get(/^\$\{?(\w+)\}?$/.exec(head)?.[1] ?? "");
    return values ? files.has(baseName(head)) || [...values].some(runs) : runs(head);
  });
}

/** More heredocs than this in one command are not taken out of its text one by one: it is judged as shell. */
const MAX_BODIES = 50;

/** The command without its heredoc bodies, when no shell of it can run them; else all of it. */
function outsideBodies(command: string, calls: Call[]): string {
  const bodies = calls.flatMap((c) => c.docs ?? []);
  if (bodies.length > MAX_BODIES || mayRunText(command, calls)) return command;
  return bodies.reduce((t, b) => t.replace(b.text, () => "\n"), command);
}

/** `callsAt`, each call followed by those of the scripts it hands to a shell (`live`: and of its live parts), from the call's folder. */
export function* scriptedAt(calls: ScriptedCall[], cwd: string | undefined, home: string, live = false): Generator<[Call, string | undefined]> {
  let n = 0;
  for (const [c, at] of callsAt(calls.map((s) => s.call), cwd, home)) {
    yield [c, at];
    const own = calls[n++]!;
    for (const s of live ? [...own.scripts, ...own.live] : own.scripts) yield* scriptedAt(s, at, home, live);
  }
}

/** A call reaches the channel, or one in a script it hands to a shell, following `cd`/`pushd`/`popd` from `cwd`. */
function callsReach(calls: ScriptedCall[], cwd: string | undefined, net: boolean, photo: boolean, home: string): boolean {
  for (const [c, at] of scriptedAt(calls, cwd, home)) {
    if (channelCall(c, at, net, photo)) return true;
    if (callRunsSecret(c, at)) return true; // a script or preload file that is, or imports, what reads the vault
  }
  return false;
}

/** A shell command that reaches the channel: per call, scripts it hands to a shell included, then over its whole text. */
function channelCommand(command: string, dialect: "sh" | "ps", cwd: string | undefined, photo: boolean, callsOnly = false): boolean {
  const calls = shellCalls(command, dialect);
  const home = process.env.HOME || homedir();
  const net = NET_RE.test(command);
  if (callsReach(scripted(calls), cwd, net, photo, home)) return true;
  if (callsOnly) return false;
  const text = normalisePaths(command.replace(/(?<![\w.-])(?:~|\$HOME|\$\{HOME\})(?=[\\/])/g, home));
  const reaches = (t: string, stars: boolean) => t.split(/[\s'"`=(),;]+/).some((w) => w.length > 1 && isAbsolute(w) && (stars || !/^[/*]+$/.test(w)) && inTelegramState(w, undefined, home));
  // Only slashes and stars (`/**` opening a doc comment) is no path in a heredoc that no shell of this command can run; anywhere else it is.
  if (NAMED_RE.test(text) || reaches(text, false) || (reaches(text, true) && reaches(normalisePaths(outsideBodies(command, calls)), true))) return true;
  if (withScripts(calls).some((c) => [...c.raw, ...c.ins, ...c.outs].some((w) => inTelegramState(w, undefined, home)))) return true;
  if (API_RE.test(text) && NET_RE.test(text)) return true; // curl, a function or alias wrapping it, a heredoc to a runtime
  if (VERB_RE.test(text) && calls.some((c) => RUNTIMES.test(baseName(c.argv[0] ?? "")))) return true;
  return lineRunsSecret(command, text, calls, dialect);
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
  reason: "claude-manager: this is the owner's alone (the Telegram channel, the private chat between people, this device's identity keys, the feedback tokens and their settings, updating Claude Code on the remotes, archiving or restoring a shared tool, the owner's permission for Hands-free, and answering a browser's questions to the owner: site permissions and the yes or no on a held action); only the owner does these, in the dashboard. Stop this step and report it to your manager or the owner.",
});
