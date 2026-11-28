import { realpathSync } from "node:fs";
import { appDir } from "../app.paths.ts";
import { stripCommitMessages } from "./policy.bash.commit.ts";
import { isClaudeConfigCall, namesClaudeConfig, namesClaudeDir, normalizePaths } from "./policy.bash.claudecfg.ts";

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
  ["env", ["-u", "-c", "-s"]], ["bunx", []], ["npx", ["-p"]], ["pnpx", []], ["nohup", []], ["time", []], ["exec", []],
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

/**
 * Arguments of the `word` call (claude-manager by default) at the command position of `t`, or null when that command is
 * something else. `assigns` collects the `NAME=value` words skipped on the way (leading or after `env`).
 */
function callArgs(t: string[], word = CLI_WORD_RE, assigns: string[] = []): string[] | null {
  let i = 0;
  const assign = () => ASSIGN_RE.test(t[i] ?? "") && assigns.push(t[i]!) > 0;
  for (;;) {
    while (assign()) i++;
    const w = t[i];
    if (w === undefined) return null;
    if (word.test(w)) return t.slice(i + 1);
    const base = w.slice(w.lastIndexOf("/") + 1);
    if (SHELL_WORDS.includes(base)) {
      const c = t.findIndex((x, j) => j > i && SHELL_C_RE.test(x));
      if (c < 0) return null;
      i = c + 1; // the quoted script is flattened into the rest of the segment: scan it as a command line
      continue;
    }
    const two = LAUNCHERS.get(`${base} ${t[i + 1]}`);
    const withArg = two ?? LAUNCHERS.get(base);
    if (!withArg) return null;
    i += two ? 2 : 1;
    while (i < t.length && (t[i]!.startsWith("-") || assign())) i += withArg.includes(t[i]!) ? 2 : 1;
    if (base === "timeout" && /^\d/.test(t[i] ?? "")) i++;
    // flock and script take a file before the command; never skip the claude-manager word itself (fails safe: owner-only)
    if ((base === "flock" || base === "script") && t[i] !== undefined && !word.test(t[i]!)) i++;
  }
}

/** Argument texts of every `word` call (claude-manager by default) at a command position in `flat`; `withAssigns` puts its `NAME=value` words first. */
function* cliCalls(flat: string, word = CLI_WORD_RE, withAssigns = false): Generator<string> {
  for (const seg of flat.split(SEGMENT_SPLIT_RE)) {
    const lines = seg.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const assigns: string[] = [];
      const args = callArgs(lines.slice(i).join(" ").split(/\s+/).filter(Boolean), word, assigns);
      if (args) yield (withAssigns ? [...assigns, ...args] : args).join(" ");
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
const CLAUDE_FLAGS = ["--resume", "--continue", "--dangerously-skip-permissions", "--permission-mode", "--mcp-config", "--plugin-dir", "--settings"];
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

/** Realpath of the app dir, once per process per literal; only a success is cached (a missing dir is retried). */
const realApp = new Map<string, string>();
function appDirReal(literal: string): string {
  const hit = realApp.get(literal);
  if (hit !== undefined) return hit;
  try {
    const real = realpathSync.native(literal);
    realApp.set(literal, real);
    return real;
  } catch {
    return literal; // fail safe: missing or unreadable, the literal path is still matched
  }
}

/** True when `flat` names the app dir (`appDir()`, e.g. a CLAUDE_MANAGER_HOME override, or its realpath) as a whole path prefix. */
function namesAppDir(flat: string): boolean {
  const literal = appDir();
  const dirs = new Set([literal, appDirReal(literal)].map((d) => d.toLowerCase().replace(/\/+$/, "")));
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
 * a session or loosens its permissions/config (CLAUDE_FLAGS).
 */
export function isHostControl(cmd: string): boolean {
  const flat = unquote(stripCommitMessages(cmd)).toLowerCase();
  if (HOST_SOCK_RE.test(flat) || APP_DIR_TOKEN_RE.test(flat) || namesAppDir(flat) || namesClaudeConfig(flat) || namesClaudeDir(flat)) return true;
  // Dot segments (`.claude//settings.json`, `/app//dir`, `x/a/../.claude`): the normalised text is matched as well.
  const norm = normalizePaths(flat);
  if (norm !== flat && (APP_DIR_TOKEN_RE.test(norm) || namesAppDir(norm) || namesClaudeConfig(norm) || namesClaudeDir(norm))) return true;
  if (flat.includes("claude")) {
    for (const args of cliCalls(flat, CLAUDE_WORD_RE, true)) {
      const ws = args.split(" ");
      if (ws.some((w) => isClaudeFlag(w) || w.startsWith(CLAUDE_CONFIG_ASSIGN))) return true;
      if (isClaudeConfigCall(ws.filter((w) => !ASSIGN_RE.test(w)))) return true;
    }
  }
  if (!flat.includes("claude-manager")) return false;
  for (const args of cliCalls(flat)) if (!isReadOnlyCall(args)) return true;
  return false;
}
