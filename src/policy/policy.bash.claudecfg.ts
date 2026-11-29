// Claude Code's own config as host control: a worker that rewrites it can drop the policy hook or add `Bash(*)`, and the
// dashboard's write token is one `curl` away. Text rules only; the `claude plugin|mcp` launch rule lives with the launcher code.
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { claudeDir } from "../app.paths.ts";

/** Config files as whole path tokens (`~/.claude/settings.json`, `/x/.mcp.json`); `.claude.jsonl` and bare `settings.json` don't count. */
const CONFIG_FILE_RE =
  /(?:^|[\s/=<>@:,(`~])(?:\.claude\/settings(?:\.local)?\.json|managed-settings(?:\.json|\.d)?|\.claude\.json|\.mcp\.json)(?=$|[\s/;&|()<>`,:])/;
/** The dashboard's token endpoint and header: whoever holds it can write through the API. */
const DASHBOARD_TOKEN_RE = /\/api\/session|x-cm-token/;
/**
 * Any local dashboard API route in shell text (`curl 127.0.0.1:5757/api/claude/file?id=x`), like isDashboardUrl for
 * WebFetch: loopback, `localhost`, `[::1]` and the wildcards, optional port. curl/wget tricks (decimal/hex hosts,
 * `--resolve`, `-K`, `-H @file`, URL globs) are policy.bash.fetch.ts's; `%61pi` and proxies are not read here, and
 * shell=allow is still arbitrary code.
 */
const DASHBOARD_API_RE = /(?:^|[^\w.-])(?:localhost\.?|127(?:\.\d+){1,3}|\[::1\]|0\.0\.0\.0|\[::\])(?::\d+)?\/+api(?=$|[/?#\s;&|()<>`])/;
/** Mutating `claude plugin(s)` / `claude mcp` / `claude config` subcommands; `list`, `get` and `validate` stay read-only. */
const MUTATING_SUBS = ["install", "uninstall", "enable", "disable", "update", "marketplace", "add", "add-json", "add-from-claude-desktop", "remove", "reset-project-choices", "prune", "configure"];
const CONFIG_SUBS = ["set", "add", "remove"];

/** True when `flat` (unquoted, lowercased) names a Claude Code config file, the dashboard token or a local dashboard API route. */
export const namesClaudeConfig = (flat: string) => CONFIG_FILE_RE.test(flat) || DASHBOARD_TOKEN_RE.test(flat) || DASHBOARD_API_RE.test(flat);

/**
 * True when a `claude` launch's argument words (leading env assignments already dropped) are a mutating plugin/mcp/config
 * call or a purge. Global flags before the subcommand are skipped (`claude --verbose purge`); `--help`/`-h` only prints.
 * Limit: a value flag's value (`--model x purge`) reads as the subcommand, so that form is not seen.
 */
export const isClaudeConfigCall = (all: string[]) =>
  !all.some((w) => w === "--help" || w === "-h") && isConfigSub(all.filter((w) => !w.startsWith("-")));

const isConfigSub = (ws: string[]) =>
  ws[0] === "purge" || (ws[0] === "project" && ws[1] === "purge") || // deletes transcripts, memory and history (PLAN/18 §8.4)
  (["plugin", "plugins", "mcp"].includes(ws[0] ?? "") && MUTATING_SUBS.includes(ws[1] ?? "")) ||
  (ws[0] === "config" && CONFIG_SUBS.includes(ws[1] ?? ""));

/** Longer tokens are not normalised; `isUncertain` (policy.bash.ts) keeps them from reaching allow instead. */
export const MAX_PATH_TOKEN_CHARS = 4096;
/** Characters that start a new path inside one token (`--file=a/..`, `>a/..`, `HEAD:a/..`); each part is resolved alone. */
const PATH_BOUNDARY_RE = /([<>=:@,])/;

/** One path with `//` collapsed, `.` dropped and `name/..` pairs resolved by a stack (linear); a `..` never cancels a `..`. */
function normalizePath(p: string): string {
  if (!p.includes("/")) return p;
  const parts = p.split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === ".." && out.length && out[out.length - 1] !== "..") out.pop();
    else out.push(part);
  }
  const last = parts[parts.length - 1];
  const trail = out.length && (last === "" || last === "." || last === "..") ? "/" : "";
  return (p.startsWith("/") ? "/" : "") + out.join("/") + trail;
}

/** One whitespace-free token, each boundary-separated path in it normalised; an over-long token is left as written. */
const normalizeToken = (t: string) =>
  !t.includes("/") || t.length > MAX_PATH_TOKEN_CHARS ? t : t.split(PATH_BOUNDARY_RE).map(normalizePath).join("");

/**
 * `flat` with every path token normalised, so `.claude//settings.json`, `./.claude/./settings.json` and
 * `.claude/a/../settings.json` read as `.claude/settings.json`. Lexical only (a symlinked `name/..` resolves elsewhere), so
 * callers test the original text too: this only ever adds matches.
 */
export const normalizePaths = (flat: string) => flat.split(/(\s+)/).map(normalizeToken).join("");

/** A token naming a `.claude` dir itself (`.claude`, `~/.claude/`, `/tmp/e/.claude`), not a file under it or `x.claude`. */
const CLAUDE_DIR_TOKEN_RE = /(?:^|[/=:@,])\.claude\/?$/;
const CMD_SEGMENT_RE = /[;&|()<>`\n]/;
const ASSIGN_RE = /^[a-z_]\w*=/;
/** Commands that only read what they are given; anything else (cp, mv, ln, rsync, tar, rm, cd, sudo, python...) counts. */
const DIR_READERS = new Set(["ls", "cat", "echo", "printf", "tree", "du", "stat", "file", "head", "tail", "wc", "grep", "egrep", "fgrep", "rg", "test", "[", "realpath", "readlink", "basename", "dirname"]);
/** `git` subcommands that leave the working tree alone (`add` only stages; `checkout`, `restore`, `rm`, `clean` write). */
const GIT_READS = new Set(["add", "status", "diff", "log", "show", "ls-files", "blame", "check-ignore"]);
const FIND_WRITE_RE = /^-(?:exec|execdir|ok|okdir|delete|fprint\w*|fls)$/;
/** Readers with a flag that runs a command or writes a file: `rg --pre <cmd>`, `tree -o <file>`. */
const readerWrites = (base: string, ws: string[]) =>
  (base === "rg" && ws.some((w) => w === "--pre" || w.startsWith("--pre="))) || (base === "tree" && ws.some((w) => /^-[a-z]*o/.test(w)));

/** The user Claude dir written through the shell: `~/.claude`, `$HOME/.claude`, `${HOME}/.claude`, as a whole segment. */
const USER_DIR_TEXT_RE = /(?:^|[=:@,])(?:~|\$home|\$\{home\})\/\.claude(?:\/|$)/;

/** Realpath of `literal`, once per process per literal; only a success is cached (a missing dir is retried). */
const realPaths = new Map<string, string>();
export function realPathCached(literal: string): string {
  const hit = realPaths.get(literal);
  if (hit !== undefined) return hit;
  try {
    const real = realpathSync.native(literal);
    realPaths.set(literal, real);
    return real;
  } catch {
    return literal; // fail safe: missing or unreadable, the literal path is still matched
  }
}

/** claudeDir() (CLAUDE_CONFIG_DIR or `$HOME/.claude`), `$HOME/.claude` and their realpaths, lowercased without a trailing `/`. */
function userClaudeDirs(): string[] {
  const literals = [claudeDir(), join(process.env.HOME || homedir(), ".claude")];
  const all = [...literals, ...literals.map(realPathCached)].map((d) => d.toLowerCase().replace(/\/+$/, ""));
  return [...new Set(all)].filter((d) => d.length > 1);
}

/** True when token `w` is the user Claude dir or a path under it (any boundary-started part: `--x=/h/.claude/a`). */
function underUserDir(w: string, dirs: string[]): boolean {
  if (USER_DIR_TEXT_RE.test(w)) return true;
  for (const dir of dirs) {
    for (let i = w.indexOf(dir); i >= 0; i = w.indexOf(dir, i + 1)) {
      if ((i === 0 || /[=:@,]/.test(w[i - 1]!)) && /^(?:\/|$)/.test(w.slice(i + dir.length, i + dir.length + 1))) return true;
    }
  }
  return false;
}

/**
 * True when a command segment names a `.claude` dir itself, or anything in the user Claude dir (`~/.claude/CLAUDE.md`,
 * `$HOME/.claude/hooks/x`, the literal claudeDir() path), with anything but a known reader: `cp x .claude/`,
 * `cp -r /tmp/e/.claude .`, `ln -sf /tmp/x ~/.claude/CLAUDE.md`, `tee ~/.claude/skills/x/SKILL.md`, or a redirection into
 * it (`>` starts its own segment, so the path is in command position). The user dir is loaded into every session (memory,
 * agents, skills, hooks, the plugin registry), so a write there is a persistent prompt injection; the project's
 * `.claude/agents/x.md` stays the edit floor's and CONFIG_FILE_RE's job. Deny-by-default over a writer list: an unknown
 * tool fails safe (main asks), while `ls .claude`, `cat ~/.claude/CLAUDE.md` and `grep -r x .claude` stay plain.
 * Limits: a tarball or zip extracted in place (`tar -xf x.tar`, no `.claude` token) is not seen, and neither is a path
 * passed by indirection (`echo .claude > l.txt` then `xargs rm < l.txt`, or a script file); a relative `.claude/x` run
 * from HOME is read as the project's.
 */
export function namesClaudeDir(flat: string): boolean {
  const dirs = userClaudeDirs();
  if (!flat.includes(".claude") && !dirs.some((d) => flat.includes(d))) return false;
  for (const seg of flat.split(CMD_SEGMENT_RE)) {
    const ws = seg.split(/\s+/).filter(Boolean);
    if (!ws.some((w) => CLAUDE_DIR_TOKEN_RE.test(w) || underUserDir(w, dirs))) continue;
    const i = ws.findIndex((w) => !ASSIGN_RE.test(w));
    const word = ws[i] ?? "";
    const base = word.slice(word.lastIndexOf("/") + 1);
    if (DIR_READERS.has(base) && !readerWrites(base, ws)) continue;
    if (base === "git" && GIT_READS.has(ws[i + 1] ?? "")) continue;
    if (base === "find" && !ws.some((w) => FIND_WRITE_RE.test(w))) continue;
    return true;
  }
  return false;
}

/** Hosts that reach the local dashboard: loopback (127/8, ::1, localhost) and the 0.0.0.0 wildcard, any port. */
const LOCAL_HOST_RE = /^(?:localhost\.?|127(?:\.\d+){3}|\[::1\]|0\.0\.0\.0|\[::\])$/;

/**
 * True when `url` points at the local dashboard API (`http://127.0.0.1:5757/api/...`): a WebFetch or MCP fetch there can
 * read the session token or write through the API, so it is host control like the matching `curl`. The WHATWG parser
 * already folds `0x7f.1`, `2130706433` and dot segments; the path is also percent-decoded and its `//` collapsed.
 */
export function isDashboardUrl(url: string): boolean {
  const raw = url.trim();
  let u: URL;
  try {
    u = new URL(raw.includes("://") ? raw : `http://${raw}`); // a bare `localhost:5757/api/x` too
  } catch {
    return false; // not a URL the fetch tool can open either
  }
  if (!LOCAL_HOST_RE.test(u.hostname.toLowerCase())) return false;
  return /^\/api(?:\/|$)/.test(decodeOrRaw(u.pathname).toLowerCase().replace(/\/{2,}/g, "/"));
}

/** Percent-decoded path, or the raw one when its escapes are malformed (still matched as written). */
function decodeOrRaw(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}
