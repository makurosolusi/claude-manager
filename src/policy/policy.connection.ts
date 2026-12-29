import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { appDir } from "../app.paths.ts";
import { fileOperands } from "./policy.three.ts";
import { CONNECTION_GUARD_MESSAGE } from "./policy.denial.ts";
import { baseName, readsScript, scripted, shellCalls, type Call, type ScriptedCall } from "./policy.shell.ts";
import type { HookInput, PolicyEnv, PolicyFs, PolicyResult } from "./policy.types.ts";

// The owner's Claude connection files (the token list, its health state, failover history and backups) are off limits to
// every agent at every protection level: an agent that "fixes" the file can cut every chat on the host off its API.
// Attended main session → ask the owner; a worker or an unattended run → deny. Best effort, like the rest of the hook:
// names, globs (matched against the real file paths), symlinks, `cd` within one command, recursive copies and archives
// of the state folder or a parent of it, and path-like strings inside code (`python -c`) and the path and command fields of MCP
// tools (never their free text). A `find`/`ls` that only lists names is no read; `-exec`, a reader downstream or a pattern naming
// a connection file still is.

/** What the agent is told (the text lives in policy.denial.ts, which the web chat reads to explain the block). */
export { CONNECTION_GUARD_MESSAGE };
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

/** The longest path the system opens (PATH_MAX: Linux 4096, macOS 1024; Windows 32767): a longer one is no file, so it isn't asked for. */
const PATH_MAX = process.platform === "win32" ? 32_767 : 4096;

/** The real path of `p` (absolute, normalised), through its nearest existing parent when it doesn't exist yet; null when nothing resolves. */
function realOf(fs: PolicyFs, p: string): string | null {
  // A longer path starts at its longest parent that could exist: asking the system for each of thousands of them took seconds.
  let at = p.length > PATH_MAX ? dirname(p.slice(0, PATH_MAX + 1)) : p;
  for (;;) {
    const real = fs.realpath(at);
    if (real !== null) return at === p ? real : join(real, p.slice(at.length));
    if (dirname(at) === at) return null;
    at = dirname(at);
  }
}

/**
 * The inside of a glob's `[…]` as the inside of a regex class: `\` and `]` stay plain characters (`[]|x]` would end the class early and
 * leave a live `|` that matches any path), and a backwards range (`z-a`), which a regex refuses, is its three characters.
 */
const classBody = (inner: string) => {
  const plain = (s: string) => s.replace(/[\\\]]/g, "\\$&");
  return inner.replace(/^!/, "^").replace(/([^])-([^])|[\\\]]/g, (m, from?: string, to?: string) =>
    from === undefined || to === undefined ? plain(m) : `${plain(from)}${from > to ? "\\-" : "-"}${plain(to)}`);
};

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
      const end = pattern.indexOf("]", i + (/[!^]/.test(pattern[i + 1] ?? "") ? 3 : 2)); // a `]` that comes first is a plain character
      if (end < 0) re += "\\[";
      else (re += `${noDot}[${classBody(pattern.slice(i + 1, end))}]`), (i = end);
    } else re += c.replace(/[.+^${}()|\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "i");
}

interface Ctx { fs: PolicyFs; home: string; dirs: string[] }

/** The state folder as spelled and as resolved, each with the connection files (and a sample backup) under it. */
function targets(c: Ctx, listing: boolean): string[] {
  return c.dirs.flatMap((d) => [...(listing ? [] : [d]), ...NAMES.map((n) => join(d, n)), join(d, NAMES[3]!, SAMPLE_BACKUP)]);
}

/** `full` is one of the state folders (not when `listing`: naming the folder to list its names is no read) or under it on a connection name (or a glob first segment). */
function inStateDir(full: string, dirs: string[], listing = false): boolean {
  return dirs.some((dir) => {
    const rel = relative(dir, full);
    if (rel.startsWith("..") || isAbsolute(rel)) return false;
    const first = rel.split(/[\\/]/)[0]!;
    return (rel === "" && !listing) || GLOB_RE.test(first) || NAME_RE.test(seg(first));
  });
}

/** `full` is a folder that holds a state folder (home, `/`). */
const isAncestor = (full: string, dirs: string[]) => dirs.some((d) => d !== full && (full === sep || d.startsWith(`${full}${sep}`)));

/**
 * True when `path` (absolute, home-relative or relative to `cwd`) names a connection file anywhere, is or resolves (also
 * through a symlink) to one, a glob that matches one or the state folder, the state folder itself, or, with `recursive`,
 * a folder holding it. `shell`: glob dot rules of sh (tool globs match dotfiles). `listing`: the path is the folder a names-only
 * `find`/`ls` lists, so the state folder itself does not count (a glob or name that reaches a connection file still does).
 */
export function touchesConnection(path: string, cwd: string | undefined, fs: PolicyFs, home = process.env.HOME || homedir(), recursive = false, shell = true, listing = false): boolean {
  if (namesConnection(path)) return true;
  const raw = path.replace(HOME_RE, home);
  if (/^[$%]/.test(raw)) return false;
  const full = isAbsolute(raw) ? resolve(raw) : resolve(cwd ?? "/", raw);
  const dir = appDir();
  const ctx: Ctx = { fs, home, dirs: [...new Set([dir, fs.realpath(dir) ?? dir])] };
  if (GLOB_RE.test(full)) {
    const re = globRegex(full, shell);
    if (targets(ctx, listing).some((t) => re.test(t))) return true;
    return recursive && ctx.dirs.some((d) => d.split(sep).some((_, i, parts) => i > 0 && re.test(parts.slice(0, i).join(sep) || sep)));
  }
  if (inStateDir(full, ctx.dirs, listing) || (recursive && isAncestor(full, ctx.dirs))) return true;
  const real = realOf(fs, full);
  return real !== null && (inStateDir(real, ctx.dirs, listing) || (recursive && isAncestor(real, ctx.dirs)));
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
  if (name === "find") {
    const expr = args.findIndex((w) => /^[-(!]/.test(w));
    return expr < 0 ? args : args.slice(0, expr);
  }
  const plain = args.filter((w) => !w.startsWith("-"));
  return PATTERN_FIRST.has(name) && !args.some((w) => w === "-e" || w === "-f") ? plain.slice(1) : plain;
}

/** `find` actions that run a program on, delete or write out the files it found. */
const FIND_ACTIONS = /^-(?:exec|execdir|ok|okdir|delete|fprint0?|fprintf|fls|files0-from)$/;
/** Programs that read no file at all, whatever their words. */
const NO_READ = new Set(["find", "ls", "echo", "printf", "true", "false", "pwd", "date", "basename", "dirname"]);
const NUM_RE = /^\+?\d+$/;
/** Filters that read stdin only: no file operand, no option that names a file, runs a program or writes (`sort --files0-from=-`, `wc --files0-from`, `grep -r`, `grep -f`). */
const STDIN_FILTERS: Record<string, { short: RegExp; long: RegExp; plain: number }> = {
  head: { short: /^-(?:\d+|[nc]\d*|q+|v+)$/, long: /^--(?:lines|bytes|quiet|silent)(?:=\d+)?$/, plain: 0 },
  sort: { short: /^-[nrufbdghiMRsVz]+$/, long: /^--(?:reverse|numeric-sort|unique|ignore-case|ignore-leading-blanks|dictionary-order|stable|version-sort)$/, plain: 0 },
  wc: { short: /^-[lwcmL]+$/, long: /^--(?:lines|words|bytes|chars)$/, plain: 0 },
  grep: { short: /^-[ivwxcnoqsFEGHhal]+$|^-[ABCm]\d*$/, long: /^--(?:ignore-case|invert-match|word-regexp|line-regexp|count|line-number|only-matching|quiet|extended-regexp|fixed-strings|no-messages)$/, plain: 1 },
};
STDIN_FILTERS.egrep = STDIN_FILTERS.fgrep = STDIN_FILTERS.grep!;
const CD = new Set(["cd", "pushd", "set-location", "sl"]);

/** `c` is a filter that reads only the text piped to it: its options are all on the safe list and it has no file operand (grep: one pattern word, or `-e` words). */
function stdinFilter(c: Call): boolean {
  const spec = STDIN_FILTERS[baseName(c.argv[0] ?? "")];
  if (!spec || baseName(c.raw[0] ?? "") !== baseName(c.argv[0] ?? "") || c.ins.length > 0 || c.outs.some((o) => o !== "/dev/null")) return false;
  const args = c.argv.slice(1);
  let plain = 0;
  let patterns = 0;
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!;
    if (w === "-e" || w === "--regexp") patterns++;
    else if (w.startsWith("-") && w.length > 1) {
      if (!spec.short.test(w) && !spec.long.test(w)) {
        // `head -n 5`, `grep -A 2`: the option's value is the next word, a number.
        if (!/^-[nc]$/.test(w) && !/^-[ABCm]$/.test(w)) return false;
        if (!NUM_RE.test(args[++i] ?? "")) return false;
      }
    } else if (!NUM_RE.test(w)) plain++;
  }
  return patterns > 0 ? plain === patterns : plain <= spec.plain;
}

/**
 * A filter given file operands of its own (`grep -n foo src/a.ts`) reads those files and not the piped names, as long as no word makes it
 * take its file list from stdin or write: no lone `-`, no `files0`/`files-from`/`output`/`compress-program` option, no `o`, `T` or `f` flag.
 * The operands themselves are checked as paths on their own.
 */
function readsOwnFiles(c: Call): boolean {
  const name = baseName(c.argv[0] ?? "");
  if (!STDIN_FILTERS[name] || baseName(c.raw[0] ?? "") !== name || c.ins.length > 0 || c.outs.some((o) => o !== "/dev/null")) return false;
  const args = c.argv.slice(1);
  if (args.some((w) => w === "-" || (/^--/.test(w) ? /files0|files-from|output|compress|file(?:=|$)|^--tmp|^--temporary/.test(w) : /^-[a-zA-Z]*[oTf]/.test(w)))) return false;
  return args.some((w) => !w.startsWith("-") && !NUM_RE.test(w));
}
/** Text that feeds one command's output into another's words (`cat $(find ...)`). */
const SUBSTITUTION_RE = /\$\(|`|<\(|>\(/;

/**
 * A `find` or `ls` that only lists names: no `-exec`/`-delete`/`-fprint`, no input or output file (`2>/dev/null` is fine), no pattern
 * that names a connection file. File names are not secret; it reads no content, so it is no read of the connection list.
 */
function listsNames(c: Call): boolean {
  const name = baseName(c.argv[0] ?? "");
  if ((name !== "find" && name !== "ls") || baseName(c.raw[0] ?? "") !== name) return false;
  if (c.ins.length > 0 || c.outs.some((o) => o !== "/dev/null") || c.raw.some((w) => /claude-?conn/i.test(w))) return false;
  return name === "ls" || !c.argv.slice(1).some((w) => FIND_ACTIONS.test(w));
}

/**
 * Whether the listed names can reach nothing that reads content: no substitution, no `xargs`/`parallel`, and every other call of the
 * command is a `cd`, a lister, a program that reads no file, or a stdin-only filter (`| head`, `| sort`, `| grep x`, `| wc -l` pass;
 * `| xargs cat`, `| sort --files0-from=-`, `| while read f; do cat $f` and `| sh` do not). A shell given its script counts by the script's calls.
 */
function namesStayNames(command: string, calls: ScriptedCall[]): boolean {
  const stays = ({ call: c, scripts }: ScriptedCall): boolean => {
    const name = baseName(c.argv[0] ?? "");
    const reads = readsScript(c) ? scripts.length > 0 && scripts.every((s) => s.every(stays)) : CD.has(name) || NO_READ.has(name) || stdinFilter(c) || readsOwnFiles(c);
    return reads && !c.raw.some((w) => /^(?:xargs|parallel)$/.test(baseName(w)));
  };
  return !SUBSTITUTION_RE.test(command) && calls.every(stays);
}

/** A names-only call touches a connection file: a word that is not a listed folder, or a listed folder that is (or globs to) a connection file. */
function listingTouches(c: Call, at: string | undefined, fs: PolicyFs, home: string): boolean {
  const listed = walkedOperands(c);
  return wordsOf(c).some((w) => !listed.includes(w) && touchesConnection(w, at, fs, home)) || listed.some((w) => touchesConnection(w, at, fs, home, false, true, true));
}

/** Every word of a call that may name a path: operands, `key=value` values, redirects and path-like pieces in code. */
function wordsOf(c: Call): string[] {
  const words = c.argv.slice(1).filter((w) => !w.startsWith("-") || w.includes("="));
  const values = words.flatMap((w) => (w.includes("=") ? [w.slice(w.indexOf("=") + 1)] : []));
  // A piece that is only separators (`/` out of `src/`) names no file.
  const pieces = c.raw.flatMap((w) => w.match(PATHLIKE_RE) ?? []).filter((p) => !/^[./]*$/.test(p));
  return [...new Set([...fileOperands(c), ...words, ...values, ...pieces, ...c.ins, ...c.outs])].filter(Boolean);
}

/** A shell command touches the files: each call's words and the scripts it hands to a shell, with `cd` followed inside the command. */
function shellTouches(command: string, dialect: "sh" | "ps", cwd: string | undefined, fs: PolicyFs, home: string): boolean {
  const calls = scripted(shellCalls(command, dialect));
  return callsTouch(calls, dialect === "sh" && namesStayNames(command, calls), cwd, fs, home);
}

function callsTouch(calls: ScriptedCall[], namesOnly: boolean, cwd: string | undefined, fs: PolicyFs, home: string): boolean {
  let at = cwd;
  for (const { call: c, scripts, live } of calls) {
    // A file named alone in backticks (`see \`x.json\``) is prose: run as a program, it is not read.
    const parts = live.map((s) => s.filter(({ call: { raw, ins } }) => raw.length > 1 || ins.length > 0 || CD.has(baseName(raw[0] ?? ""))));
    if ([...scripts, ...parts].some((s) => callsTouch(s, namesOnly, at, fs, home))) return true;
    const name = baseName(c.argv[0] ?? "");
    if (CD.has(name)) {
      const to = c.argv.slice(1).find((w) => !w.startsWith("-")) ?? home;
      const raw = to.replace(HOME_RE, home);
      at = isAbsolute(raw) ? resolve(raw) : resolve(at ?? "/", raw);
      continue;
    }
    if (c.raw.some(namesConnection)) return true;
    if (namesOnly && listsNames(c)) {
      if (listingTouches(c, at, fs, home)) return true;
      continue;
    }
    if (wordsOf(c).some((w) => touchesConnection(w, at, fs, home))) return true;
    if (recursiveCall(c)) {
      // No path operand: a recursive grep/rg/find/... walks the current folder (`cd ~/.claude-manager; grep -r x`).
      const walked = walkedOperands(c);
      if ((walked.length > 0 ? walked : ["."]).some((w) => touchesConnection(w, at, fs, home, true))) return true;
    }
  }
  return false;
}

/** Input fields of an MCP tool that hold a path (or a list of them): `path`, `file_path`, `src`, `dest`, `outputDir`, `args`, `uri`, ... */
const PATH_KEY_RE = /^(?:paths?|files?|filenames?|filepaths?|dirs?|directory|folders?|roots?|cwd|src|source|dest|destination|target|from|to|uri|url|urls|resource|resources|location|document|documents|args|argv)$|(?:_|[a-z])(?:path|paths|file|files|dir|folder|uri|url)$/i;
/** Fields that hold a command line for a shell-like MCP tool. */
const COMMAND_KEY_RE = /^(?:command|cmd|commands|script|shell|exec|bash|code)$/i;

/**
 * What an MCP tool's input reads by path, and what it runs: the values of path-like and command-like fields, at any depth. Free text
 * (a `body`, `title`, `text`, `note`, `query`) is prose, not a read: a filed request that only mentions the folder reads nothing.
 */
function mcpFields(v: unknown): { paths: string[]; commands: string[]; texts: string[] } {
  const out = { paths: [] as string[], commands: [] as string[], texts: [] as string[] };
  const walk = (x: unknown, k: string) => {
    if (typeof x === "string") {
      out.texts.push(x);
      if (COMMAND_KEY_RE.test(k)) out.commands.push(x);
      else if (PATH_KEY_RE.test(k)) out.paths.push(x);
    } else if (Array.isArray(x)) x.forEach((e) => walk(e, k));
    else if (x && typeof x === "object") for (const [kk, vv] of Object.entries(x)) walk(vv, kk);
  };
  walk(v, "");
  return out;
}

/**
 * A word of free text names a connection file, or is a path/glob that reaches one (`file:///.../claude-connection.json`, `~/.claude-m*\/claude-c*`).
 * Prose that only mentions the app folder, or a feature called "claude-connection", is not a hit.
 */
function textNamesConnection(text: string, cwd: string | undefined, fs: PolicyFs, home: string): boolean {
  return text.split(/[\s'"`()<>|;,{}]+/).some((raw) => {
    const w = raw.replace(/[.:!]+$/, "");
    if (!/[\\/]|claude-conn/i.test(w)) return false;
    return namesConnection(w) || /claude-conn[\w.-]*[*?[]/i.test(w) || (/[\\/]/.test(w) && touchesConnection(w, cwd, fs, home, false, true, true));
  });
}

/** Whether the call reaches a connection file, by tool. */
function callTouches(input: HookInput, cwd: string | undefined, fs: PolicyFs, home: string): boolean {
  const tool = typeof input.tool_name === "string" ? input.tool_name : "";
  const ti = typeof input.tool_input === "object" && input.tool_input !== null ? (input.tool_input as Record<string, unknown>) : {};
  if (SHELL.includes(tool)) return typeof ti.command === "string" && shellTouches(ti.command, tool === "PowerShell" ? "ps" : "sh", cwd, fs, home);
  if (tool.startsWith("mcp__")) {
    const { paths, commands, texts } = mcpFields(ti);
    // A path field is one path (or a glob); a command field is a command line; any other field is prose: it is only flagged when a word
    // in it names a connection file or a glob/path under the app folder that reaches one, whatever its key (`url: file://...`, `input`, `pattern`).
    const pathHit = (p: string) => touchesConnection(p, cwd, fs, home) || (/[\s=]/.test(p) && (p.match(PATHLIKE_RE) ?? []).some((q) => !/^[./]*$/.test(q) && touchesConnection(q, cwd, fs, home)));
    return paths.some(pathHit) || commands.some((s) => shellTouches(s, "sh", cwd, fs, home)) || texts.some((s) => textNamesConnection(s, cwd, fs, home));
  }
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
