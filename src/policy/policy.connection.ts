import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { appDir } from "../app.paths.ts";
import { fileOperands } from "./policy.three.ts";
import { baseName, shellCalls, type Call } from "./policy.shell.ts";
import type { HookInput, PolicyEnv, PolicyFs, PolicyResult } from "./policy.types.ts";

// The owner's Claude connection files (the token list, its health state, failover history and backups) are off limits to
// every agent at every protection level: an agent that "fixes" the file can cut every chat on the host off its API.
// Attended main session → ask the owner; a worker or an unattended run → deny. Best effort, like the rest of the hook:
// names, globs (matched against the real file paths), symlinks, `cd` within one command, recursive copies and archives
// of the state folder or a parent of it, and path-like strings inside code (`python -c`) and MCP tool arguments.

/** What the agent is told. */
export const CONNECTION_GUARD_MESSAGE =
  "claude-manager: this is the claude-manager Claude connection list (the owner's API tokens for every chat on this host), not a project secret. Do not read or write it. Ask the owner to change it in Settings › Claude › Connections.";
export const CONNECTION_RULE = "owner:connection";

/** File names in the state folder: list, state, history, backups folder; `.tmp` files of an atomic write share the prefix. */
const NAMES = ["claude-connection.json", "claude-connection.state.json", "claude-connection.history.jsonl", "claude-connection.backups"];
const NAME_RE = /^claude-connection\.(?:json|state\.json|history\.jsonl|backups)(?![\w-])/i;
/** A backup file's shape, so a glob over the backups folder matches too. */
const SAMPLE_BACKUP = "20261212T000000000Z-00000000.json";
const SHELL = ["Bash", "Monitor", "PowerShell"];
const PATH_FIELDS = ["file_path", "notebook_path", "path"];
const HOME_RE = /^(?:~|\$HOME|\$\{HOME\}|%USERPROFILE%|\$\{?env:(?:USERPROFILE|HOME)\}?)(?=$|[\\/])/i;
const GLOB_RE = /[*?[]/;
/** Path-like pieces inside a longer word (`open('~/.claude-manager/x')`, `--file=/a/b`). */
const PATHLIKE_RE = /(?:~|\$\{?HOME\}?|\.{1,2})?\/[^\s'"`()<>|;,]*/g;
/** Programs that walk a folder they are given; with these, a parent of the state folder reads it too. */
const ALWAYS_RECURSIVE = new Set(["tar", "bsdtar", "gtar", "zip", "7z", "7za", "ditto", "find", "rg", "ag", "ack", "rsync", "rclone", "restic", "borg"]);
const RECURSIVE_WITH_FLAG = new Set(["cp", "scp", "grep", "egrep", "fgrep", "zip", "chmod", "chown"]);
const RECURSIVE_FLAG_RE = /^(?:-[a-zA-Z]*[rRa][a-zA-Z]*|--recursive|--archive)$/;

/** A path segment as the disk opens it: Windows' trailing dots/spaces and `:stream` dropped. */
const seg = (s: string) => s.replace(/:.*$/, "").replace(/(?<=[^.])[. ]+$/, "");
const namesConnection = (p: string) => p.split(/[\\/]/).some((s) => NAME_RE.test(seg(s)));

/** The real path of `p`, through its nearest existing parent when it doesn't exist yet; null when nothing resolves. */
function realOf(fs: PolicyFs, p: string): string | null {
  for (let at = p, rest = ""; ; rest = join(basename(at), rest), at = dirname(at)) {
    const real = fs.realpath(at);
    if (real !== null) return rest ? join(real, rest) : real;
    if (dirname(at) === at) return null;
  }
}

/**
 * A glob as a whole-path regex (case-insensitive: macOS and Windows disks ignore case). With `shell`, `*`, `?` and `**`
 * don't match a leading `.` in a name unless the pattern spells it, as in sh (`~/*` skips `~/.claude-manager`).
 */
function globRegex(pattern: string, shell: boolean): RegExp {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    const nameStart = i === 0 || pattern[i - 1] === "/";
    const noDot = shell && nameStart ? "(?!\\.)" : "";
    if (c === "*" && pattern[i + 1] === "*") {
      i++;
      const slash = pattern[i + 1] === "/";
      if (slash) i++; // `**/` also matches no folder at all
      // No nested `*` over the same characters: these stay linear on long paths.
      re += !shell ? ".*" : slash ? "(?:(?!\\.)[^/]+/)*" : "(?!\\.)[^/]*(?:/(?!\\.)[^/]*)*";
    } else if (c === "*") re += `${noDot}[^/]*`;
    else if (c === "?") re += `${noDot}[^/]`;
    else if (c === "[") {
      const end = pattern.indexOf("]", i + 2);
      if (end < 0) re += "\\[";
      else (re += `${noDot}[${pattern.slice(i + 1, end).replace(/^!/, "^").replace(/\\/g, "\\\\")}]`), (i = end);
    } else re += c.replace(/[.+^${}()|\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "i");
}

interface Ctx { fs: PolicyFs; home: string; dirs: string[] }

/** The state folder as spelled and as resolved, each with the connection files (and a sample backup) under it. */
function targets(c: Ctx): string[] {
  return c.dirs.flatMap((d) => [d, ...NAMES.map((n) => join(d, n)), join(d, NAMES[3]!, SAMPLE_BACKUP)]);
}

/** `full` is one of the state folders or under it on a connection name (or a glob first segment). */
function inStateDir(full: string, dirs: string[]): boolean {
  return dirs.some((dir) => {
    const rel = relative(dir, full);
    if (rel.startsWith("..") || isAbsolute(rel)) return false;
    const first = rel.split(/[\\/]/)[0]!;
    return rel === "" || GLOB_RE.test(first) || NAME_RE.test(seg(first));
  });
}

/** `full` is a folder that holds a state folder (home, `/`). */
const isAncestor = (full: string, dirs: string[]) => dirs.some((d) => d !== full && (full === sep || d.startsWith(`${full}${sep}`)));

/**
 * True when `path` (absolute, home-relative or relative to `cwd`) names a connection file anywhere, is or resolves (also
 * through a symlink) to one, a glob that matches one or the state folder, the state folder itself, or, with `recursive`,
 * a folder holding it. `shell`: glob dot rules of sh (tool globs match dotfiles).
 */
export function touchesConnection(path: string, cwd: string | undefined, fs: PolicyFs, home = process.env.HOME || homedir(), recursive = false, shell = true): boolean {
  if (namesConnection(path)) return true;
  const raw = path.replace(HOME_RE, home);
  if (/^[$%]/.test(raw)) return false;
  const full = isAbsolute(raw) ? resolve(raw) : resolve(cwd ?? "/", raw);
  const dir = appDir();
  const ctx: Ctx = { fs, home, dirs: [...new Set([dir, fs.realpath(dir) ?? dir])] };
  if (GLOB_RE.test(full)) {
    const re = globRegex(full, shell);
    if (targets(ctx).some((t) => re.test(t))) return true;
    return recursive && ctx.dirs.some((d) => d.split(sep).some((_, i, parts) => i > 0 && re.test(parts.slice(0, i).join(sep) || sep)));
  }
  if (inStateDir(full, ctx.dirs) || (recursive && isAncestor(full, ctx.dirs))) return true;
  const real = realOf(fs, full);
  return real !== null && (inStateDir(real, ctx.dirs) || (recursive && isAncestor(real, ctx.dirs)));
}

/** A call walks the folders it is given (tar, find, cp -r, grep -r, ...). */
function recursiveCall({ argv: [head = "", ...args] }: Call): boolean {
  const name = baseName(head);
  return ALWAYS_RECURSIVE.has(name) || (RECURSIVE_WITH_FLAG.has(name) && args.some((w) => RECURSIVE_FLAG_RE.test(w)));
}

/** Programs whose first plain word is a pattern, not a path (unless `-e`/`-f` gave the pattern). */
const PATTERN_FIRST = new Set(["grep", "egrep", "fgrep", "rg", "ag", "ack"]);

/** The words a call walks as folders: its path operands only (no pattern, no `find` expression, no option values). */
function walkedOperands(c: Call): string[] {
  const name = baseName(c.argv[0] ?? "");
  const args = c.argv.slice(1);
  if (name === "find") return args.slice(0, Math.max(0, args.findIndex((w) => /^[-(!]/.test(w))) || args.length);
  const plain = args.filter((w) => !w.startsWith("-"));
  return PATTERN_FIRST.has(name) && !args.some((w) => w === "-e" || w === "-f") ? plain.slice(1) : plain;
}

/** `-name` values of a note picture: a content hash (8 to 64 hex digits), optionally with a `*` or an image extension. */
const ASSET_NAME_RE = /^[0-9a-f]{8,64}(?:\*|\.(?:png|jpe?g|gif|webp)|\.\*)?$/i;
const FIND_ACTIONS = /^-(?:exec|execdir|ok|okdir|delete|fprint0?|fprintf|fls)$/;

/** A `find` that only lists files by the name of a note picture: it prints names, reads no content, so it is no read of the connection list. */
function findsNoteAsset(c: Call): boolean {
  if (baseName(c.argv[0] ?? "") !== "find") return false;
  const args = c.argv.slice(1);
  const names = args.flatMap((w, i) => (/^-i?name$/.test(w) && args[i + 1] !== undefined ? [args[i + 1]!] : []));
  return names.length > 0 && names.every((n) => ASSET_NAME_RE.test(n)) && !args.some((w) => FIND_ACTIONS.test(w)) && c.outs.length === 0;
}

/** Every word of a call that may name a path: operands, `key=value` values, redirects and path-like pieces in code. */
function wordsOf(c: Call): string[] {
  const words = c.argv.slice(1).filter((w) => !w.startsWith("-") || w.includes("="));
  const values = words.flatMap((w) => (w.includes("=") ? [w.slice(w.indexOf("=") + 1)] : []));
  // A piece that is only separators (`/` out of `src/`) names no file.
  const pieces = c.raw.flatMap((w) => w.match(PATHLIKE_RE) ?? []).filter((p) => !/^[./]*$/.test(p));
  return [...new Set([...fileOperands(c), ...words, ...values, ...pieces, ...c.ins, ...c.outs])].filter(Boolean);
}

/** A shell command touches the files: each call's words, with `cd` followed inside the command. */
function shellTouches(command: string, dialect: "sh" | "ps", cwd: string | undefined, fs: PolicyFs, home: string): boolean {
  let at = cwd;
  for (const c of shellCalls(command, dialect)) {
    const name = baseName(c.argv[0] ?? "");
    if (name === "cd" || name === "pushd" || name === "set-location" || name === "sl") {
      const to = c.argv.slice(1).find((w) => !w.startsWith("-")) ?? home;
      const raw = to.replace(HOME_RE, home);
      at = isAbsolute(raw) ? resolve(raw) : resolve(at ?? "/", raw);
      continue;
    }
    if (c.raw.some(namesConnection)) return true;
    if (findsNoteAsset(c)) continue;
    if (wordsOf(c).some((w) => touchesConnection(w, at, fs, home))) return true;
    if (recursiveCall(c) && walkedOperands(c).some((w) => touchesConnection(w, at, fs, home, true))) return true;
  }
  return false;
}

/** String values anywhere in an MCP tool's input. */
const stringsOf = (v: unknown): string[] =>
  typeof v === "string" ? [v] : Array.isArray(v) ? v.flatMap(stringsOf) : v && typeof v === "object" ? Object.values(v).flatMap(stringsOf) : [];

/** Whether the call reaches a connection file, by tool. */
function callTouches(input: HookInput, cwd: string | undefined, fs: PolicyFs, home: string): boolean {
  const tool = typeof input.tool_name === "string" ? input.tool_name : "";
  const ti = typeof input.tool_input === "object" && input.tool_input !== null ? (input.tool_input as Record<string, unknown>) : {};
  if (SHELL.includes(tool)) return typeof ti.command === "string" && shellTouches(ti.command, tool === "PowerShell" ? "ps" : "sh", cwd, fs, home);
  if (tool.startsWith("mcp__")) return stringsOf(ti).some((s) => namesConnection(s) || (s.match(PATHLIKE_RE) ?? []).some((p) => !/^[./]*$/.test(p) && touchesConnection(p, cwd, fs, home)));
  if (tool === "Grep" || tool === "Glob") {
    const root = typeof ti.path === "string" && ti.path ? ti.path : cwd ?? "/";
    const glob = tool === "Glob" ? ti.pattern : ti.glob;
    if (typeof glob === "string" && glob) {
      const pattern = isAbsolute(glob) || HOME_RE.test(glob) ? glob : join(root, glob.includes("/") ? glob : `**/${glob}`);
      return touchesConnection(pattern, cwd, fs, home, false, false) || touchesConnection(root, cwd, fs, home);
    }
    return touchesConnection(root, cwd, fs, home, tool === "Grep");
  }
  return PATH_FIELDS.map((k) => ti[k]).some((p) => typeof p === "string" && p !== "" && touchesConnection(p, cwd, fs, home));
}

/** The decision for a call touching the connection files, or null when it doesn't: main attended → ask, else deny. */
export function connectionGuard(input: HookInput, row: string, main: boolean, fs: PolicyFs, env: PolicyEnv): PolicyResult | null {
  const cwd = typeof input.cwd === "string" && isAbsolute(input.cwd) ? input.cwd : undefined;
  if (!callTouches(input, cwd, fs, env.HOME || process.env.HOME || homedir())) return null;
  const attended = main && env.CLAUDE_MANAGER_UNATTENDED !== "1";
  return { decision: attended ? "ask" : "deny", row, cap: null, rule: CONNECTION_RULE, reason: CONNECTION_GUARD_MESSAGE };
}
