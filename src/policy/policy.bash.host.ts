import { appDir } from "../app.paths.ts";
import { stripCommitMessages } from "./policy.bash.commit.ts";
import { isClaudeConfigCall, namesClaudeConfig, normalizePaths, realPathCached } from "./policy.bash.claudecfg.ts";
import { cliCalls } from "./policy.bash.launch.ts";

// Shell text that touches the `control` cap: the host socket, the app dir, `claude-manager` calls off the read-only
// allowlist, Claude Code config and `claude plugin|mcp|config` mutations. Hook fast path: light imports only.

/** Quotes and backslashes removed, so `.e""nv`, `.\env` and `"git" push` read as the shell would. */
export const unquote = (cmd: string) => cmd.replace(/[\\'"]/g, "");

/** `host.sock` as a whole file name: `host.socket.test.ts` and `host.sock.bak` don't count. */
const HOST_SOCK_RE = /host\.sock(?![\w.-])/;
/** The Claude Code launcher as a command word: `claude`, a path to it, or the `@anthropic-ai/claude-code` package. */
const CLAUDE_WORD_RE = /^(?:.*\/)?claude(?:-code)?(?:@[\w.^~-]*)?$/;
/**
 * The claude-manager data dir as a path (`~/.claude-manager`, `$HOME/.claude-manager/x`, `.claude-manager/config.json`).
 * A bare mention (`grep .claude-manager README.md`, `docs/claude-manager.md`) doesn't count.
 */
const APP_DIR_PATH_RE = /\/\.claude-manager(?=$|[\s/;&|()<>`,:])|(?:^|[\s=<>@:,(`])\.claude-manager\//;
const MANAGER_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** cli.ts answers these before loading any command. */
const GLOBAL_READ_ONLY = ["help", "-h", "--help", "-v", "--version"];
const HELP_FLAGS = ["-h", "--help"];
const sub = (...subs: string[]) => (args: string[]) => subs.includes(args[0] ?? "");
const onlyJson = (args: string[]) => args.every((w) => w === "--json");
/** Allowlist (B1): the only `claude-manager` calls that read without changing the host, policy, config or workers. */
const READ_ONLY = new Map<string, (args: string[]) => boolean>([
  ["doctor", () => true],
  ["stats", () => true],
  ["sync", () => true],
  ["roles", (a) => a.length === 0],
  ["tier", (a) => a.length === 0],
  ["workers", (a) => a.every((w) => w === "--json" || MANAGER_ID_RE.test(w)) && a.filter((w) => w !== "--json").length <= 1],
  ["budget", onlyJson],
  ["policy", sub("show", "audit")],
  ["orders", (a) => onlyJson(a[0] === "list" ? a.slice(1) : a)],
  ["sleep", sub("status", "report")],
  ["host", sub("status")],
  ["devices", sub("list")],
  ["projects", sub("list")],
  ["sessions", sub("list")],
  // Not read-only, but append-only: the manager's decision log has no edit or delete path, so it is not host control.
  ["decisions", sub("add", "list")],
]);
/** Registered commands that just print usage on `-h`/`--help` (cli.ts checks it before `run`). */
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

const namesControl = (flat: string) => HOST_SOCK_RE.test(flat) || APP_DIR_PATH_RE.test(flat) || namesAppDir(flat) || namesClaudeConfig(flat);

/** True when shell text touches `control`: host socket, app dir path, Claude config, dashboard API, or a mutating CLI call. */
export function isHostControl(cmd: string): boolean {
  const flat = unquote(stripCommitMessages(cmd)).toLowerCase();
  if (namesControl(flat)) return true;
  const norm = normalizePaths(flat); // `.claude//settings.json`, `x/a/../.claude-manager`
  if (norm !== flat && namesControl(norm)) return true;
  if (flat.includes("claude")) {
    for (const args of cliCalls(flat, CLAUDE_WORD_RE, false, false)) if (isClaudeConfigCall(args.split(" "))) return true;
  }
  if (!flat.includes("claude-manager")) return false;
  for (const args of cliCalls(flat)) if (!isReadOnlyCall(args)) return true;
  return false;
}
