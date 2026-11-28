// Claude Code's own config as host control: a worker that rewrites it can drop the policy hook or add `Bash(*)`, and the
// dashboard's write token is one `curl` away. Text rules only; the `claude plugin|mcp` launch rule lives with the launcher code.

/** Config files as whole path tokens (`~/.claude/settings.json`, `/x/.mcp.json`); `.claude.jsonl` and bare `settings.json` don't count. */
const CONFIG_FILE_RE =
  /(?:^|[\s/=<>@:,(`~])(?:\.claude\/settings(?:\.local)?\.json|managed-settings(?:\.json|\.d)?|\.claude\.json|\.mcp\.json)(?=$|[\s/;&|()<>`,:])/;
/** The dashboard's token endpoint and header: whoever holds it can write through the API. */
const DASHBOARD_TOKEN_RE = /\/api\/session|x-cm-token/;
/** Mutating `claude plugin(s)` / `claude mcp` / `claude config` subcommands; `list`, `get` and `validate` stay read-only. */
const MUTATING_SUBS = ["install", "uninstall", "enable", "disable", "update", "marketplace", "add", "add-json", "add-from-claude-desktop", "remove", "reset-project-choices", "prune", "configure"];
const CONFIG_SUBS = ["set", "add", "remove"];

/** True when `flat` (unquoted, lowercased) names a Claude Code config file or the dashboard token endpoint. */
export const namesClaudeConfig = (flat: string) => CONFIG_FILE_RE.test(flat) || DASHBOARD_TOKEN_RE.test(flat);

/** True when a `claude` launch's argument words (leading env assignments already dropped) are a mutating plugin/mcp/config call. */
export const isClaudeConfigCall = (ws: string[]) =>
  (["plugin", "plugins", "mcp"].includes(ws[0] ?? "") && MUTATING_SUBS.includes(ws[1] ?? "")) ||
  (ws[0] === "config" && CONFIG_SUBS.includes(ws[1] ?? ""));

/** One `name/..` pair; the boundary before it (`/`, `>`, `=`...) is kept, and a `..` never cancels another `..`. */
const DOTDOT_PAIR_RE = /(^|[/<>=:@,])(?!\.\.(?:\/|$))[^/<>=:@,]+\/\.\.(?:\/|$)/;

/** One whitespace-free token with `//` collapsed, `/./` and a trailing `/.` dropped and `name/..` pairs resolved. */
function normalizeToken(t: string): string {
  if (!t.includes("/")) return t;
  let s = t.replace(/\/{2,}/g, "/").replace(/\/(?:\.\/)+/g, "/").replace(/^(?:\.\/)+/, "").replace(/\/\.$/, "/");
  for (let prev = ""; prev !== s; ) [prev, s] = [s, s.replace(DOTDOT_PAIR_RE, "$1")];
  return s;
}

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

/**
 * True when a command segment names a `.claude` dir itself with anything but a known reader: `cp x .claude/`,
 * `cp -r /tmp/e/.claude .`, `ln -s /tmp/foo .claude`, `rm -rf .claude`, or a redirection into it (`>` starts its own
 * segment, so the dir is in command position). Deny-by-default over a writer list: an unknown tool fails safe (main
 * asks), while `ls .claude`, `echo .claude` and `grep -r x .claude` stay plain. Files under the dir are the edit floor's
 * and CONFIG_FILE_RE's job. Limit: a tarball or zip extracted in place (`tar -xf x.tar`, no `.claude` token) is not seen.
 */
export function namesClaudeDir(flat: string): boolean {
  if (!flat.includes(".claude")) return false;
  for (const seg of flat.split(CMD_SEGMENT_RE)) {
    const ws = seg.split(/\s+/).filter(Boolean);
    if (!ws.some((w) => CLAUDE_DIR_TOKEN_RE.test(w))) continue;
    const i = ws.findIndex((w) => !ASSIGN_RE.test(w));
    const word = ws[i] ?? "";
    const base = word.slice(word.lastIndexOf("/") + 1);
    if (DIR_READERS.has(base)) continue;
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
