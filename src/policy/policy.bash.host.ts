import { appDir } from "../app.paths.ts";
import { stripCommitMessages } from "./policy.bash.commit.ts";
import { isClaudeConfigCall, namesClaudeConfig, normalizePaths, realPathCached } from "./policy.bash.claudecfg.ts";
import { cliCalls } from "./policy.bash.launch.ts";
import { trueWhenSpent } from "./policy.bash.limits.ts";
import { maskLiveBinary } from "./policy.bash.livebin.ts";
import { runsSourceCli } from "./policy.bash.srccli.ts";

// Shell text that touches the `control` cap: the host socket, the app dir, `claude-manager` calls off the read-only
// allowlist, Claude Code config and `claude plugin|mcp|config` mutations. Hook fast path: light imports only.

/** Quotes and backslashes removed, so `.e""nv`, `.\env` and `"git" push` read as the shell would. */
export const unquote = (cmd: string) => cmd.replace(/[\\'"]/g, "");

/** `host.sock` as a whole file name: `host.socket.test.ts` and `host.sock.bak` don't count. */
const HOST_SOCK_RE = /host\.sock(?![\w.-])/;
/** The Claude Code launcher as a command word: `claude`, a path to it, or the `@anthropic-ai/claude-code` package. */
const CLAUDE_WORD_RE = /^(?:.*\/)?claude(?:-code)?(?:@[\w.^~-]*)?$/;
/**
 * The claude-manager data dir as a whole path word (`~/.claude-manager`, `.claude-manager/config.json`, a bare
 * `cd .claude-manager`, after which any relative path is inside it). `docs/claude-manager.md`, `.claude-manager-x` don't count.
 */
const APP_DIR_PATH_RE = /(?:^|[\s/=<>@:,(`;&|])\.claude-manager(?=$|[\s/;&|()<>`,:])/;
/**
 * The CLI name stored for later (`alias c=claude-manager`, `x=claude-manager; $x ...`), or an identity variable set by
 * hand: the host session (`decisions add` records it) or the Claude Code session (`grant` keys overlays to it, so
 * setting it would grant another session's workers). ponytail: other aliasing (`ln -s`, a function, a script) is not seen.
 */
const IDENTITY_SET_RE = /claude_manager_host_session=|claude_code_session_id=/;
const ALIAS_ASSIGN_RE = /(?:^|[;&|(`])[a-z_][\w-]*=/g;
const CLI_NAME_RE = /claude-manager(?=$|[;&|()<>`@])/g;
function storesCli(flat: string): boolean {
  if (IDENTITY_SET_RE.test(flat)) return true;
  return flat.split(/\s+/).some((w) => {
    if (!w.includes("claude-manager") || !w.includes("=")) return false;
    // One pass per word: the value starts at the first assignment, and the name ends it directly or as a path's last part.
    const ends = new Set([...w.matchAll(ALIAS_ASSIGN_RE)].map((m) => m.index + m[0].length));
    const first = Math.min(...[...ends].slice(0, 1), Infinity);
    return [...w.matchAll(CLI_NAME_RE)].some((m) => ends.has(m.index) || (w[m.index - 1] === "/" && m.index > first));
  });
}
/**
 * An identity variable named other than by a plain expansion (`+=`, `read X`, `for X in`, `printf -v X`, `unset X`,
 * `env -u X`, `${X:=v}`): a possible write, so no CLI call beside it is read-only. ponytail: a name built at run time
 * or a sourced file is not seen.
 */
const IDENTITY_WRITE_RE = /(?<!\$\{?)\b(?:claude_manager_host_session|claude_code_session_id)(?!\w)|\$\{(?:claude_manager_host_session|claude_code_session_id):?=/;
const MANAGER_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** cli.ts answers these before loading any command. */
const GLOBAL_READ_ONLY = ["help", "-h", "--help", "-v", "--version"];
const HELP_FLAGS = ["-h", "--help"];
const sub = (...subs: string[]) => (args: string[]) => subs.includes(args[0] ?? "");
/** `workers status` reads beat files: only `--json` and `--session <id>`. */
const statusArgs = (a: string[]) => a.at(-1) !== "--session" && a.every((w, i) => w === "--json" || w === "--session" || (a[i - 1] === "--session" && /^[\w-]+$/.test(w)));
const onlyJson = (args: string[]) => args.every((w) => w === "--json");
/** `brain list|search`: only `--json`, `--global`, `--project <dir>` and (search) plain words; writes stay control. */
const brainFlags = (a: string[], words: boolean) =>
  a.at(-1) !== "--project" && a.every((w, i) => w === "--json" || w === "--global" || w === "--project" || a[i - 1] === "--project" || (words && !w.startsWith("-")));
const brainRead = (a: string[]) => (a[0] === "list" ? brainFlags(a.slice(1), false) : a[0] === "search" && a.length > 1 && brainFlags(a.slice(1), true));
/** Allowlist (B1): the only `claude-manager` calls that read without changing the host, policy, config or workers. */
const READ_ONLY = new Map<string, (args: string[]) => boolean>([
  ["doctor", () => true],
  ["guide", () => true],
  ["stats", () => true],
  ["sync", () => true],
  ["roles", (a) => a.length === 0],
  ["tier", (a) => a.length === 0],
  ["workers", (a) => (a[0] === "status" ? statusArgs(a.slice(1)) : a.every((w) => w === "--json" || MANAGER_ID_RE.test(w)) && a.filter((w) => w !== "--json").length <= 1)],
  ["budget", onlyJson],
  ["policy", sub("show", "audit")],
  ["orders", (a) => onlyJson(a[0] === "list" ? a.slice(1) : a)],
  ["sleep", sub("status", "report")],
  ["host", sub("status")],
  ["devices", sub("list")],
  ["projects", sub("list")],
  ["sessions", sub("list")],
  ["brain", brainRead],
  // `add` is append-only, not read-only (the log has no edit or delete path): a main or manager session may record.
  // A worker's `decisions add` is control (isReadOnlyCall), so it can't forge its manager's decisions.
  ["decisions", sub("add", "list")],
  // A main or manager session grants its own workers inside the delegation (`grant`); a worker's is control.
  ["grant", (a) => a.length > 0],
]);
/** Registered commands that just print usage on `-h`/`--help` (cli.ts checks it before `run`). */
const HELP_ONLY = ["install", "uninstall", "dashboard", "run", "update", "attach"];

/** True when one `claude-manager` call's argument text (lowercased, unquoted) is on the read-only allowlist. */
function isReadOnlyCall(argText: string, fromWorker: boolean): boolean {
  const all = argText.trim().split(/\s+/).filter(Boolean);
  if (fromWorker && (all[0] === "decisions" || all[0] === "grant") && all[1] !== "list") return false;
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

const namesControl = (flat: string) => HOST_SOCK_RE.test(flat) || APP_DIR_PATH_RE.test(flat) || namesAppDir(flat) || namesClaudeConfig(flat);

/**
 * True when shell text touches `control`: host socket, app dir path, Claude config, dashboard API, or a mutating CLI call.
 * `fromWorker` (a subagent's call): `decisions add` and `grant` (not their `list`) are control too. `cwd` resolves a relative `src/cli.ts`.
 */
export function isHostControl(cmd: string, fromWorker = false, cwd?: string): boolean {
  return trueWhenSpent(() => hostControl(cmd, fromWorker, cwd));
}

function hostControl(cmd: string, fromWorker: boolean, cwd: string | undefined): boolean {
  const plain = unquote(stripCommitMessages(cmd));
  // A shell with no `-c` or `xargs` runs text the command may hold in a commit message or behind the masked live binary.
  const named = unquote(cmd).toLowerCase();
  // The installed binary's path names the app dir: read-only calls through it and `ls`/`stat` of it are not control.
  const writesIdentity = IDENTITY_WRITE_RE.test(unquote(cmd.replace(/\\\n/g, "")).toLowerCase());
  const readOnly = (args: string) => !writesIdentity && isReadOnlyCall(args, fromWorker);
  const flat = maskLiveBinary(plain.toLowerCase(), readOnly);
  if (namesControl(flat)) return true;
  const norm = normalizePaths(flat); // `.claude//settings.json`, `x/a/../.claude-manager`
  if (norm !== flat && namesControl(norm)) return true;
  if (flat.includes("claude")) {
    for (const args of cliCalls(flat, CLAUDE_WORD_RE, false, false)) if (isClaudeConfigCall(args.split(" "))) return true;
  }
  if (storesCli(flat)) return true;
  if (runsSourceCli(plain, unquote(cmd), cwd, readOnly)) return true;
  if (!named.includes("claude-manager")) return false;
  for (const args of cliCalls(flat, undefined, false, true, named)) if (!readOnly(args)) return true;
  return false;
}
