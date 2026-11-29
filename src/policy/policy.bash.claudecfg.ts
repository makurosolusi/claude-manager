// Claude Code's own config and the dashboard API in shell text: both touch the `control` cap. Text rules only; the
// `claude plugin|mcp|config` launch scan lives with the launcher code (policy.bash.host.ts).
import { realpathSync } from "node:fs";

/** Config files as whole path tokens (`.claude/settings.local.json`, `/x/.mcp.json`, `.envrc`); bare `settings.json` doesn't count. */
const CONFIG_FILE_RE = /(?:^|[\s/=<>@:,(`~])(?:\.claude\/settings[\w.-]*\.json|\.mcp\.json|\.envrc)(?=$|[\s/;&|()<>`,:])/;
/** The dashboard's token endpoint and header: whoever holds it can write through the API. */
const DASHBOARD_TOKEN_RE = /\/api\/session|x-cm-token/;
/**
 * A `host[:port]/api` route in shell text (`curl 127.0.0.1:5757/api/x`); the host is checked by localHost.
 * ponytail: a host held in a variable (`U=127.0.0.1; curl $U:5757/api`) is not seen.
 */
const API_ROUTE_RE = /(?:^|[^\w.-])(\[[0-9a-f:.]+\]|[\w.-]+)(?::\d+)?\/+api(?=$|[/?#\s;&|()<>`])/g;
/** Mutating `claude plugin(s)` / `claude mcp` / `claude config` subcommands; `list`, `get` and `validate` stay read-only. */
const MUTATING_SUBS = ["install", "uninstall", "enable", "disable", "update", "marketplace", "add", "add-json", "add-from-claude-desktop", "remove", "reset-project-choices", "prune", "configure"];
const CONFIG_SUBS = ["set", "add", "remove"];

/** True when `flat` (unquoted, lowercased) names a Claude Code config file, the dashboard token or a local dashboard API route. */
export const namesClaudeConfig = (flat: string) =>
  CONFIG_FILE_RE.test(flat) || DASHBOARD_TOKEN_RE.test(flat) || [...flat.matchAll(API_ROUTE_RE)].some((m) => localHost(m[1]!));

/**
 * True when a `claude` launch's argument words are a mutating plugin/mcp/config call or a purge. Flags are skipped
 * (`claude --verbose purge`); `--help`/`-h` only prints. Limit: a value flag's value (`--model x purge`) reads as the subcommand.
 */
export const isClaudeConfigCall = (all: string[]) =>
  !all.some((w) => w === "--help" || w === "-h") && isConfigSub(all.filter((w) => !w.startsWith("-")));

const isConfigSub = (ws: string[]) =>
  ws[0] === "purge" || (ws[0] === "project" && ws[1] === "purge") || // deletes transcripts, memory and history (PLAN/18 §8.4)
  (["plugin", "plugins", "mcp"].includes(ws[0] ?? "") && MUTATING_SUBS.includes(ws[1] ?? "")) ||
  (ws[0] === "config" && CONFIG_SUBS.includes(ws[1] ?? ""));

/** Longer tokens are not normalised (linear-time bound); they are still matched as written. */
const MAX_PATH_TOKEN_CHARS = 4096;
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
 * `flat` with every path token normalised, so `.claude//settings.json` and `.claude/a/../settings.json` read as
 * `.claude/settings.json`. Lexical only, so callers test the original text too: this only ever adds matches.
 */
export const normalizePaths = (flat: string) => flat.split(/(\s+)/).map(normalizeToken).join("");

/** Realpath of `literal`, once per process per literal; only a success is cached (a missing dir is retried). */
const realPaths = new Map<string, string>();
export function realPathCached(literal: string): string {
  const hit = realPaths.get(literal);
  if (hit !== undefined) return hit;
  try {
    const real = realpathSync.native(literal);
    realPaths.set(literal, real);
    return real;
  } catch (err) {
    // Missing or unreadable: the literal path is still matched, so nothing is lost.
    if ((err as NodeJS.ErrnoException).code) return literal;
    throw err;
  }
}

/** Hosts that reach the local dashboard: loopback (127/8, ::1, IPv4-mapped 127/8, localhost) and the wildcards, any port. */
const LOCAL_HOST_RE = /^(?:localhost\.?|127(?:\.\d+){3}|\[::1\]|\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]|0\.0\.0\.0|\[::\])$/;

/** True when `host` (shell text) is a local host once the WHATWG parser folds it (`127.1`, `2130706433`, `0x7f000001`, `[0:0:0:0:0:0:0:1]`). */
function localHost(host: string): boolean {
  try {
    return LOCAL_HOST_RE.test(new URL(`http://${host}/`).hostname.toLowerCase());
  } catch (err) {
    if (err instanceof TypeError) return false; // not a host a client could reach either
    throw err;
  }
}

/**
 * True when `url` points at the local dashboard API (`http://127.0.0.1:5757/api/...`). The WHATWG parser already folds
 * `0x7f.1`, `2130706433` and dot segments; the path is also percent-decoded and its `//` collapsed.
 */
export function isDashboardUrl(url: string): boolean {
  const raw = url.trim();
  let u: URL;
  try {
    u = new URL(raw.includes("://") ? raw : `http://${raw}`); // a bare `localhost:5757/api/x` too
  } catch (err) {
    if (err instanceof TypeError) return false; // not a URL the fetch tool can open either
    throw err;
  }
  if (!LOCAL_HOST_RE.test(u.hostname.toLowerCase())) return false;
  return /^\/api(?:\/|$)/.test(decodeOrRaw(u.pathname).toLowerCase().replace(/\/{2,}/g, "/"));
}

/** Percent-decoded path, or the raw one when its escapes are malformed (still matched as written). */
function decodeOrRaw(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch (err) {
    if (err instanceof URIError) return path;
    throw err;
  }
}
