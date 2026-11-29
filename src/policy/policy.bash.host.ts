import { appDir } from "../app.paths.ts";
import { stripCommitMessages } from "./policy.bash.commit.ts";
import { isClaudeConfigCall, namesClaudeConfig, namesClaudeDir, normalizePaths, realPathCached } from "./policy.bash.claudecfg.ts";
import { FETCH_HINT_RE, FETCH_WORDS, isFetchTrick, OPAQUE_CALL } from "./policy.bash.fetch.ts";
import { isKillFloor } from "./policy.bash.kill.ts";

// Host control (owner-only like a push, §3 step 2): the host socket, the app dir, `claude-manager` calls off the
// read-only allowlist and session-taking Claude Code launches. Hook fast path: light imports only.

/** Quotes and backslashes removed, so `.e""nv`, `.\env` and `"git" push` read as the shell would. */
export const unquote = (cmd: string) => cmd.replace(/[\\'"]/g, "");

/** `host.sock` as a whole file name: `host.socket.test.ts` and `host.sock.bak` don't count. */
const HOST_SOCK_RE = /host\.sock(?![\w.-])/;
/**
 * A `claude-manager` call counts only as the command word of a shell segment (bare name or a path ending in
 * `/claude-manager`, optional `@version`), so `grep claude-manager README.md`, `cat docs/claude-manager.md` and
 * `echo claude-manager host stop` (echo prints, it runs nothing) are plain text. Segments end at `;&|()<>` or a backtick;
 * a newline starts a new command, but the arguments still run to the segment end (a `\`-continued line keeps going; an
 * extra word only ever makes a call owner-only).
 */
const CLI_WORD_RE = /^(?:.*\/)?claude-manager(?:@[\w.^~-]*)?$/;
const SEGMENT_SPLIT_RE = /[;&|()<>`]/;
const ASSIGN_RE = /^[a-z_]\w*=/;
const SHELL_WORDS = ["sh", "bash", "zsh", "dash"];
const SHELL_C_RE = /^-[a-z]*c$/;
/** Words that pass the command position on, with the options that take a separate argument. Shell keywords included (`if x; then claude-manager ...`). */
const LAUNCHERS = new Map<string, string[]>([
  // env -S/--split-string is not listed: its value is a command line, scanned in place (callArgs).
  ["env", ["-u", "-c", "-p"]], ["bunx", []], ["npx", ["-p"]], ["pnpx", []], ["nohup", []], ["time", []], ["exec", ["-a"]],
  ["command", []], ["xargs", ["-i", "-n", "-p", "-l", "-s", "-d", "-e", "-a"]], ["timeout", ["-s", "-k"]], ["nice", ["-n"]],
  ["sudo", ["-u", "-g", "-h", "-p", "-c", "-d", "-r", "-t"]],
  ["watch", ["-n", "--interval"]], ["setsid", []], ["stdbuf", ["-i", "-o", "-e"]], ["caffeinate", ["-t", "-w"]],
  ["flock", ["-w", "-E", "--timeout", "--conflict-exit-code"]], ["unbuffer", []], ["chronic", []],
  ["script", ["-t"]], // macOS `script [-q] file cmd` (and Linux `script -q -c cmd file`: -c is left as a plain flag)
  // Package runners (two words, `npm exec -- pkg` included) and script runners (`node .../claude-code/cli.js`).
  ["bun x", []], ["pnpm dlx", ["-p", "--package"]], ["yarn dlx", ["-p", "--package"]], ["npm exec", ["-p", "--package", "-c", "--call", "-w", "--workspace"]],
  ["node", ["-r", "--require", "--import", "--loader", "-C", "--conditions"]], ["bun", []],
  ...["if", "then", "else", "elif", "while", "until", "do", "!", "{"].map((k): [string, string[]] => [k, []]),
]);

/** An option that is unknown to LAUNCHERS and may take a separate value (`-x`, `--long`), so the next word may be that value. */
const BARE_OPTION_RE = /^-[a-z]$|^--[a-z][\w-]*$/;
/** `env -S` value glued on (`-Sclaude-manager`, `--split-string=claude-manager`): the rest is the command word. */
const ENV_SPLIT_RE = /^(?:-s|--split-string=)(.+)$/;

/** What callArgs needs besides the words: the call word, where `NAME=value` words go, and when an unread script counts. */
interface CallScan { word: RegExp; assigns: string[]; opaque: boolean }

/**
 * Arguments of the `scan.word` call at the command position of `t` (from `start`), [OPAQUE_CALL] when the call can't be
 * read, or null when that command is something else. `assigns` collects the `NAME=value` words skipped on the way.
 * After an unknown option that may take a value (`exec -a x cmd`), both readings are scanned: fails safe.
 */
function callArgs(t: string[], scan: CallScan, start = 0, viaXargs = false): string[] | null {
  let i = start;
  let xargs = viaXargs;
  let ambiguous = -1;
  const assign = () => ASSIGN_RE.test(t[i] ?? "") && scan.assigns.push(t[i]!) > 0;
  for (;;) {
    while (assign()) i++;
    const w = t[i];
    if (w === undefined) return xargs && scan.opaque ? [OPAQUE_CALL] : null; // bare `xargs` runs what stdin names
    if (scan.word.test(w)) return xargs ? [OPAQUE_CALL] : t.slice(i + 1);
    const base = w.slice(w.lastIndexOf("/") + 1);
    if (SHELL_WORDS.includes(base)) {
      const c = t.findIndex((x, j) => j > i && SHELL_C_RE.test(x));
      if (c < 0) return scan.opaque ? [OPAQUE_CALL] : null; // reads a script from stdin or a file
      i = c + 1; // the quoted script is flattened into the rest of the segment: scan it as a command line
      continue;
    }
    const two = LAUNCHERS.get(`${base} ${t[i + 1]}`);
    const withArg = two ?? LAUNCHERS.get(base);
    if (!withArg) return ambiguous === i ? callArgs(t, scan, i + 1, xargs) : null;
    if (base === "xargs") xargs = true;
    i += two ? 2 : 1;
    for (; i < t.length && (t[i]!.startsWith("-") || assign()); i++) {
      const f = t[i]!;
      if (ASSIGN_RE.test(f)) continue;
      if (base === "env" && (f === "-s" || f === "--split-string")) { i++; break; } // the value is the command line
      const glued = base === "env" ? ENV_SPLIT_RE.exec(f) : null;
      if (glued) { t = [...t]; t[i] = glued[1]!; break; }
      if (withArg.includes(f)) i++;
      else if (BARE_OPTION_RE.test(f)) ambiguous = i + 1;
    }
    if (base === "timeout" && /^\d/.test(t[i] ?? "")) i++;
    // flock and script take a file before the command; never skip the call word itself (fails safe: owner-only)
    if ((base === "flock" || base === "script") && t[i] !== undefined && !scan.word.test(t[i]!)) i++;
  }
}

/** True when some word of `flat` is the call word, so an unread script (OPAQUE_CALL) may run it. */
const hasCallWord = (flat: string, word: RegExp) => flat.split(/[\s;&|()<>`]+/).some((w) => word.test(w));

/**
 * Argument texts of every `word` call (claude-manager by default) at a command position in `flat`; `withAssigns` puts its
 * `NAME=value` words first. `opaqueShells`: a shell with no `-c` counts as a call (OPAQUE_CALL) when `flat` names the word.
 */
function* cliCalls(flat: string, word = CLI_WORD_RE, withAssigns = false, opaqueShells = true): Generator<string> {
  const opaque = hasCallWord(flat, word);
  for (const seg of flat.split(SEGMENT_SPLIT_RE)) {
    const lines = seg.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const scan: CallScan = { word, assigns: [], opaque: opaque && opaqueShells };
      const args = callArgs(lines.slice(i).join(" ").split(/\s+/).filter(Boolean), scan);
      if (args) yield (withAssigns ? [...scan.assigns, ...args] : args).join(" ");
    }
  }
}

/**
 * The Claude Code launcher as a command word: `claude`, a path to it, the `@anthropic-ai/claude-code` package
 * (npx/bunx/dlx/npm exec), or a script under a claude-code dir (`node .../@anthropic-ai/claude-code/cli.js`).
 */
const CLAUDE_WORD_RE = /^(?:.*\/)?claude(?:-code)?(?:@[\w.^~-]*)?$|(?:^|\/)claude-code[^/]*\/(?:.*\/)?[\w.-]+\.[cm]?js$/;
/** Pointing a launch at another config dir (another account's sessions, settings and hooks) is risky with no flag. */
const CLAUDE_CONFIG_ASSIGN = "claude_config_dir=";
/**
 * Launcher flags that take over another session or loosen a new one: resume/continue (a manager or another worker's
 * session), skip-permissions/permission-mode, and the config, plugin and settings overrides. `--flag=value` counts; a
 * single-dash cluster containing r or c (`-rc`) counts as -r/-c.
 */
const CLAUDE_FLAGS = [
  "--resume", "--continue", "--dangerously-skip-permissions", "--permission-mode", "--mcp-config", "--plugin-dir", "--settings",
  // Lowercased like the text: --allowedTools, --disallowedTools.
  "--allowedtools", "--allowed-tools", "--disallowedtools", "--disallowed-tools", "--add-dir",
];
const CLAUDE_SHORT_RE = /^-[a-z]*[rc][a-z]*$/;
const isClaudeFlag = (w: string) => CLAUDE_FLAGS.some((f) => w === f || w.startsWith(`${f}=`)) || CLAUDE_SHORT_RE.test(w);
/**
 * The claude-manager data dir as a path token (`~/.claude-manager`, `$HOME/.claude-manager/x`, `cd .claude-manager`):
 * config.json, the compiled policy, host/grants, host/mod, the vault and the audit live there. `docs/claude-manager.md` and
 * `.claude-manager-x` don't count.
 */
const APP_DIR_TOKEN_RE = /(?:^|[\s/=<>@:,(`~])\.claude-manager(?=$|[\s/;&|()<>`,:])/;
const MANAGER_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** cli.ts answers these before loading any command. */
const GLOBAL_READ_ONLY = ["help", "-h", "--help", "-v", "--version"];
const HELP_FLAGS = ["-h", "--help"];
const sub = (...subs: string[]) => (args: string[]) => subs.includes(args[0] ?? "");
const onlyJson = (args: string[]) => args.every((w) => w === "--json");
/**
 * Allowlist (B1): the only `claude-manager` calls that read without changing the host, policy, config or workers.
 * Every other subcommand (and any future one) is host control. `stats`/`sync` only refresh the derived analytics DB
 * from transcripts already on disk. `workers` lists only with no action: `--json` and at most one manager id (a UUID),
 * so a future action word is owner-only too.
 */
const READ_ONLY = new Map<string, (args: string[]) => boolean>([
  ["doctor", () => true],
  ["stats", () => true],
  ["sync", () => true],
  ["roles", (a) => a.length === 0],
  ["tier", (a) => a.length === 0],
  ["workers", (a) => a.every((w) => w === "--json" || MANAGER_ID_RE.test(w)) && a.filter((w) => w !== "--json").length <= 1],
  ["budget", onlyJson], // `set` and `add` change limits: an agent must not raise its own budget
  ["triage", onlyJson], // `mode` is owner-only
  ["policy", sub("show", "audit")],
  ["sleep", sub("status", "report")],
  ["host", sub("status")],
  ["devices", sub("list")],
  ["projects", sub("list")],
  ["sessions", sub("list")],
]);
/** Owner-only registered commands that still just print usage on `-h`/`--help` (cli.ts checks it before `run`; not `hook`/`mcp`). */
const HELP_ONLY = ["install", "uninstall", "dashboard", "run", "update", "attach"];

/** True when one `claude-manager` call's argument text (lowercased, unquoted) is on the read-only allowlist. */
function isReadOnlyCall(argText: string): boolean {
  const all = argText.trim().split(/\s+/).filter(Boolean);
  if (all.some((w) => w.startsWith("#"))) return false; // a comment or a literal `#`: can't tell which words bash passes
  const [cmd = "", ...args] = all;
  if (!cmd || GLOBAL_READ_ONLY.includes(cmd)) return true;
  if (args.some((w) => HELP_FLAGS.includes(w)) && (READ_ONLY.has(cmd) || HELP_ONLY.includes(cmd))) return true;
  return READ_ONLY.get(cmd)?.(args) ?? false;
}

/** True when `flat` names the app dir (`appDir()`, e.g. a CLAUDE_MANAGER_HOME override, or its realpath) as a whole path prefix. */
function namesAppDir(flat: string): boolean {
  const literal = appDir();
  const dirs = new Set([literal, realPathCached(literal)].map((d) => d.toLowerCase().replace(/\/+$/, "")));
  for (const dir of dirs) {
    for (let i = flat.indexOf(dir); dir && i >= 0; i = flat.indexOf(dir, i + 1)) {
      if (!/[\w.-]/.test(flat[i + dir.length] ?? "")) return true;
    }
  }
  return false;
}

/**
 * Host control, owner-only like a push: text that talks to the host socket or names the app dir (any read or write of
 * claude-manager's own state), a `claude-manager` call off the read-only allowlist, or a Claude Code launch that resumes
 * a session or loosens its permissions/config (CLAUDE_FLAGS). `worker` (any row but main): every Claude Code launch counts,
 * since a child `claude` carries no agent_id and would run as the owner's main row. Also dashboard fetch tricks (curl/wget).
 */
export function isHostControl(cmd: string, worker = false): boolean {
  const cased = unquote(stripCommitMessages(cmd));
  const flat = cased.toLowerCase();
  if (HOST_SOCK_RE.test(flat) || APP_DIR_TOKEN_RE.test(flat) || namesAppDir(flat) || namesClaudeConfig(flat) || namesClaudeDir(flat)) return true;
  // Dot segments (`.claude//settings.json`, `/app//dir`, `x/a/../.claude`): the normalised text is matched as well.
  const norm = normalizePaths(flat);
  if (norm !== flat && (APP_DIR_TOKEN_RE.test(norm) || namesAppDir(norm) || namesClaudeConfig(norm) || namesClaudeDir(norm))) return true;
  if (flat.includes("kill") && isKillFloor(stripCommitMessages(cmd).toLowerCase())) return true; // quotes kept: `pkill -f "bun run dev"` is one pattern
  if (flat.includes("claude")) {
    for (const args of cliCalls(flat, CLAUDE_WORD_RE, true)) {
      const ws = args.split(" ");
      if (worker || ws.includes(OPAQUE_CALL)) return true;
      if (ws.some((w) => isClaudeFlag(w) || w.startsWith(CLAUDE_CONFIG_ASSIGN))) return true;
      if (isClaudeConfigCall(ws.filter((w) => !ASSIGN_RE.test(w)))) return true;
    }
  }
  if (FETCH_HINT_RE.test(flat)) {
    // Case kept: curl -K (config) and -H (header) differ from -k and -h. An unread script is not counted here (`curl x | sh`).
    for (const [tool, re] of FETCH_WORDS) for (const args of cliCalls(cased, re, false, false)) if (isFetchTrick(args, tool)) return true;
  }
  if (!flat.includes("claude-manager")) return false;
  for (const args of cliCalls(flat)) if (!isReadOnlyCall(args)) return true;
  return false;
}
