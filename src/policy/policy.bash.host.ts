import { appDir } from "../app.paths.ts";
import { stripCommitMessages } from "./policy.bash.commit.ts";
import { isClaudeConfigCall, namesClaudeConfig, namesClaudeDir, normalizePaths, realPathCached } from "./policy.bash.claudecfg.ts";
import { FETCH_HINT_RE, FETCH_WORDS, isFetchTrick, OPAQUE_CALL } from "./policy.bash.fetch.ts";
import { ASSIGN_RE, cliCalls } from "./policy.bash.launch.ts";
import { isKillFloor } from "./policy.bash.kill.ts";

// Host control (owner-only like a push, §3 step 2): the host socket, the app dir, `claude-manager` calls off the
// read-only allowlist and session-taking Claude Code launches. Hook fast path: light imports only.

/** Quotes and backslashes removed, so `.e""nv`, `.\env` and `"git" push` read as the shell would. */
export const unquote = (cmd: string) => cmd.replace(/[\\'"]/g, "");

/** `host.sock` as a whole file name: `host.socket.test.ts` and `host.sock.bak` don't count. */
const HOST_SOCK_RE = /host\.sock(?![\w.-])/;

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
  ["orders", (a) => onlyJson(a[0] === "list" ? a.slice(1) : a)], // `clear` and `sync` change settings: owner-only
  ["sleep", sub("status", "report")],
  ["host", sub("status")],
  ["devices", sub("list")],
  ["projects", sub("list")],
  ["sessions", sub("list")],
]);
/** Owner-only registered commands that still just print usage on `-h`/`--help` (cli.ts checks it before `run`; not `hook`/`mcp`). */
const HELP_ONLY = ["install", "uninstall", "dashboard", "run", "update", "attach"];

/** Read-only for main, owner-only for workers: `orders` lists which owner orders are live, which a worker could time a push to. */
const MAIN_READ_ONLY = ["orders"];

/** True when one `claude-manager` call's argument text (lowercased, unquoted) is on the read-only allowlist (for `worker`). */
function isReadOnlyCall(argText: string, worker: boolean): boolean {
  const all = argText.trim().split(/\s+/).filter(Boolean);
  if (all.some((w) => w.startsWith("#"))) return false; // a comment or a literal `#`: can't tell which words bash passes
  const [cmd = "", ...args] = all;
  if (!cmd || GLOBAL_READ_ONLY.includes(cmd)) return true;
  if (worker && MAIN_READ_ONLY.includes(cmd)) return false;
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
  for (const args of cliCalls(flat)) if (!isReadOnlyCall(args, worker)) return true;
  return false;
}
