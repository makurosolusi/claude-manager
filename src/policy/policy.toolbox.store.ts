import { homedir } from "node:os";
import nodePath from "node:path";
import { appDir } from "../app.paths.ts";
import { baseName, type Call, runsStdin, shellCalls, withScripts } from "./policy.shell.ts";
import { callsAt } from "./policy.telegram.ts";
import { cliWords, gitSub, sedReads, underState } from "./policy.three.ts";
import { record } from "./policy.toolbox.verbs.ts";
import type { HookInput, PolicyResult } from "./policy.types.ts";

// No agent writes the tool store or the app's config.json: which paths those are, and which shell calls could write there.
// One rule for every program: a call that names them in its own words, code or stdin is refused unless it is a known
// reader in a reading form. Limits: a path put together at run time, a script file, and a link (`ln -s ~ /tmp/x`) are not seen.
// Hook fast path: light imports only.

export const SHELLS = ["Bash", "Monitor", "PowerShell"];

const BRACES = /\{([^{}]*(?:,|\.\.)[^{}]*)\}/;
/** `{a,b}` as the words a shell makes of it; a range or a long row of braces reads as `*`. */
export function braces(word: string): string[] {
  const m = BRACES.exec(word);
  if (!m) return [word];
  if (word.split("{").length > 5) {
    let flat = word;
    for (let n = 0; n < 5; n++) flat = flat.replace(new RegExp(BRACES, "g"), "*");
    return [flat];
  }
  const parts = m[1]!.includes(",") ? m[1]!.split(",") : ["*"];
  return parts.flatMap((x) => braces(word.slice(0, m.index) + x + word.slice(m.index + m[0].length)));
}

/** True when the path segment is `name`, or a glob a shell could expand to it (a leading wildcard skips dot names). */
const couldBe = (segment: string, name: string) =>
  segment === name || (/[*?[]/.test(segment) && !(/^[*?[]/.test(segment) && name.startsWith(".")) && new Bun.Glob(segment).match(name));

/**
 * The host's history hashes (toolbox.history.state.ts), the install manifest that says which reviewer and toolsmith are
 * ours (policy.toolbox.roles.ts), and the temp name their atomic write takes: part of the store.
 */
const isStateFile = (name: string) => couldBe(name, "toolbox-history.json") || couldBe(name, "manifest.json") || /^\.cm-.*(?:\.tmp$|[*?[])/.test(name);

/**
 * What no agent writes: the tool store, the app's settings (config.json), which also hold what the roles are told, and the
 * owner's answers to a browser's questions (`browser/sessions`, `browser/permissions.json`).
 */
type Kept = "store" | "config" | "browser";
/** `state`: the state folder as a whole, which holds all of them. */
type Place = Kept | "state";

/**
 * Under the state folder: `browser` as a whole, `browser/sessions` and all in it, or `browser/permissions.json` with its
 * lock and temp files. The rest of `browser/` (shots, videos) is free.
 */
function isAnswersFile([folder, entry, ...deeper]: string[]): boolean {
  if (folder === undefined || !couldBe(folder, "browser")) return false;
  if (entry === undefined || couldBe(entry, "sessions")) return true;
  return deeper.length === 0 && (couldBe(entry, "permissions.json") || entry.startsWith("permissions.json."));
}

/** Whether `path` can name something no agent writes, or the state folder as a whole; without case (`underState`). */
function place(path: string, cwd?: string, home = process.env.HOME || homedir(), p: typeof nodePath = nodePath, dir = appDir()): Place | null {
  const low = (s: string) => s.toLowerCase();
  let found: "state" | null = null;
  for (const word of braces(path)) {
    const rel = underState(low(word), cwd === undefined ? undefined : low(cwd), low(home), p, low(dir));
    if (rel === null) {
      if (/toolbox/i.test(word)) return "store";
      continue;
    }
    const want = p.join(low(dir), "toolbox").split(p.sep);
    const have = p.join(low(dir), rel).split(p.sep);
    const deep = have.indexOf("**");
    const parent = want.slice(0, -1);
    if (have.length === want.length && parent.every((s, i) => couldBe(have[i]!, s))) {
      if (isStateFile(have.at(-1)!)) return "store";
      if (couldBe(have.at(-1)!, "config.json")) return "config";
    }
    if (!have.slice(0, deep < 0 ? want.length : Math.min(deep, want.length)).every((s, i) => couldBe(s, want[i]!))) {
      if (parent.every((s, i) => couldBe(have[i] ?? "", s)) && isAnswersFile(have.slice(parent.length))) return "browser";
      continue;
    }
    if (deep >= 0 || have.length >= want.length) return "store";
    if (have.length === want.length - 1) found = "state";
  }
  return found;
}

/** True when `path` is in the tool store, or is the store folder. */
export const isToolStore = (path: string, cwd?: string, home?: string, p?: typeof nodePath, dir?: string): boolean => place(path, cwd, home, p, dir) === "store";
/** True when `path` is the app's own settings file. */
export const isAppConfig: typeof isToolStore = (...where) => place(...where) === "config";
/** True when `path` holds the owner's answers to a browser's questions, or is the folder they are in. */
export const isBrowserAnswers: typeof isToolStore = (...where) => place(...where) === "browser";

/** Where tests make their throwaway homes. No other folder counts: the home has aliases (`/System/Volumes/Data/…`). */
const TEMP = /^(?:\/private)?(?:\/tmp|\/var\/folders)\//;
/** A path that is plainly in a temp folder, outside our own state folder: a `.claude-manager` there is some other one. */
function inTemp(path: string): boolean {
  if (!nodePath.isAbsolute(path) || /[$`]/.test(path)) return false;
  const full = nodePath.resolve(path);
  return TEMP.test(full) && nodePath.relative(appDir(), full).startsWith("..");
}
/** A path through a folder named `.claude-manager`, whatever stands before it (`~bip`, `$X`), as a path in the state folder. */
function byFolderName(path: string): string | null {
  if (inTemp(path)) return null;
  const segments = path.split(/[\\/]+/);
  const at = segments.findIndex((s) => couldBe(s.toLowerCase(), ".claude-manager"));
  return at < 0 ? null : nodePath.join(appDir(), ...segments.slice(at + 1).map((s) => s.replace(/:.*$/, "")));
}
/** The folder and a name in it as strings that code joins: `".claude-manager", "toolbox"`, `".claude-manager/" + "toolbox"`. */
const JOINED = /\.claude-manager[\\/]*["'`][\s,+"'`\\/]*(toolbox|toolbox-history\.json|manifest\.json|config\.json|browser[\s,+"'`\\/]+(?:sessions|permissions\.json))(?![\w-])/i;

/** What a word names by its own text: as one path, or in the middle of code, where the folder alone does not count. */
function named(word: string): Place | null {
  if (!/\.c/i.test(word)) return null;
  const at = (path: string) => (/\.c/i.test(path) && /[\\/]/.test(path) ? byFolderName(path) : null);
  for (const w of /\s/.test(word) ? [] : braces(word)) {
    const path = at(w);
    const found = path && place(path);
    if (found) return found;
  }
  const joined = JOINED.exec(word)?.[1]?.toLowerCase();
  if (joined) return joined === "config.json" ? "config" : joined.startsWith("browser") ? "browser" : "store";
  for (const token of word.split(/[\s'"`=(),;<>|&\]}!]+/)) {
    const path = at(token);
    const found = path && place(path);
    if (found && found !== "state") return found;
  }
  return null;
}

/** Shell words that open, close or move between commands, or set variables, and write no file. */
const SYNTAX = [
  "cd", "pushd", "popd", "set-location", "sl", "chdir", "for", "select", "case", "done", "fi", "esac", "}", "read", ":", "true", "false", "pwd", "date",
  "export", "declare", "local", "readonly", "typeset",
];
/** Programs that only read the files they name. A call that touches the store with any other program is refused. */
const READERS = new Set([
  ...SYNTAX, "cat", "head", "tail", "ls", "stat", "wc", "grep", "egrep", "fgrep", "cut", "nl", "od", "strings", "diff", "cmp", "test", "[", "[[",
  "shasum", "sha256sum", "md5", "md5sum", "jq", "du", "basename", "dirname", "realpath", "readlink", "echo", "printf",
  "get-content", "gc", "get-childitem", "gci", "dir", "test-path", "get-filehash", "select-string", "sls",
]);
/** Readers with an option that writes a file or starts a program: a reader only without it. */
const WRITE_OPTS: Record<string, RegExp> = {
  less: /^(?:-[a-zA-Z]*[oO]|--log)/i, more: /^(?:-[a-zA-Z]*[oO]|--log)/i, file: /^(?:-[a-zA-Z]*C|--compile)/,
  tree: /^(?:-[a-zA-Z]*o|--output)/, sort: /^(?:-[a-zA-Z]*o|--o|--compress)/, rg: /^--pre(?:=|$)/,
  find: /^-(?:delete|exec|execdir|ok|okdir|fls|fprint0?|fprintf)$/,
};
const GIT_READS = new Set(["log", "show", "diff", "status", "blame", "grep"]);
/** Programs whose first word is a pattern: text that names the store there gives no path to what follows. */
const PATTERNS = /^(?:[ef]?grep|rg|git|sls|select-string)$/;
/** `of=x`, `--target-directory=x`, `-o/x`: the path in the word. */
const value = (w: string) => w.replace(/^(?:of=|--?[\w-]+=|-[a-zA-Z]+(?=[~/$]))/, "");

/** The call is a known reader, used in a reading form. */
export function reads([head = "", ...args]: string[]): boolean {
  const name = baseName(head);
  if (name === "sed") return sedReads(args);
  if (name === "git") return GIT_READS.has(gitSub(args)) && !args.some((w) => /^--ou(?:t(?:p(?:ut?)?)?)?(?:=|$)/.test(w) || (gitSub(args) === "grep" && /^(?:-[a-zA-Z]*O|--op)/.test(w)));
  if (/^[gmn]?awk$/.test(name)) {
    const program = args.filter((w, i) => !w.startsWith("-F") && args[i - 1] !== "-F");
    return !program.some((w) => /[>|]|system\s*\(|^-[fiEl]|^--(?:file|include|exec|load|source)/.test(w));
  }
  if (Object.hasOwn(WRITE_OPTS, name)) return !args.some((w) => WRITE_OPTS[name]!.test(w));
  return READERS.has(name);
}

const GIT_MESSAGE = /^(?:commit|tag|merge|notes|stash)$/;

/**
 * The words that can be a path or code, and what the call gets on stdin. Left out as text: a commit message, a test name,
 * what `gh` and our own CLI are told in sentences, and a script a shell was given, whose calls are judged themselves.
 */
export function ownWords(call: Call): string[] {
  const { argv, raw, docs = [] } = call;
  const name = baseName(argv[0] ?? "");
  const cli = cliWords(argv) !== null;
  const git = name === "git" && GIT_MESSAGE.test(gitSub(argv.slice(1)));
  const script = argv.length === 1 && /^(?:sh|bash|zsh|dash|ksh|cmd|powershell|pwsh)$/.test(name);
  const stdin = cli || git || name === "gh" || script || (docs.length > 0 && runsStdin(call) === "shell") ? [] : docs.map((d) => d.text);
  let words = raw;
  if (git) words = raw.filter((w, i) => !/^(?:-[a-zA-Z]*m|--message)$/.test(raw[i - 1] ?? "") && !/^(?:--message=|-[a-zA-Z]*m.)/.test(w));
  else if (name === "bun" && argv[1] === "test") words = raw.filter((w, i) => !/^(?:-t|--test-name-pattern)$/.test(raw[i - 1] ?? "") && !w.startsWith("--test-name-pattern="));
  else if (cli || name === "gh" || script) {
    const rest = cli && !raw.includes("tools") ? raw.indexOf("--") : -1; // `secret exec x -- <command>` runs it
    words = raw.filter((w, i) => (rest >= 0 && i > rest) || !/\s/.test(w));
  }
  return [...words, ...stdin];
}

/** `cp` with the store as a source only: its destination is elsewhere, and it makes no link back. */
function copiesOut(args: string[], touches: (w: string) => unknown): boolean {
  let last = "";
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!;
    if (/^(?:-[a-zA-Z]*[ls]|--(?:link|symbolic))/.test(w)) return false;
    const target = /^(?:--t[a-z-]*(?:=|$)|-[a-zA-Z]*?t)(.*)$/.exec(w);
    if (target) return !touches(target[1] || (args[i + 1] ?? ""));
    if (w === "-S" || w === "--suffix") i++;
    else if (!w.startsWith("-")) last = w;
  }
  return !touches(last);
}

/**
 * What a shell call could write, move, delete or link into: it names something kept or the whole state folder, or
 * runs from inside one, and is not a reader. After such a name `xargs` with a non-reader counts too, and so does a shell
 * or interpreter that takes its program from a pipe.
 */
export function shellWritesStore(input: HookInput, cwd: string | undefined): Kept | null {
  const { command } = record(input.tool_input);
  if (!SHELLS.includes(String(input.tool_name)) || typeof command !== "string") return null;
  const kept = (found: Place): Kept => (found === "state" ? "store" : found);
  const home = process.env.HOME || homedir();
  const folders = new Map([["", cwd]]); // per subshell
  const folderOf = (group: string): string | undefined => (folders.has(group) ? folders.get(group) : folderOf(group.slice(0, Math.max(0, group.lastIndexOf(".")))));
  const held = new Map<string, Place>(); // variables that hold such a path
  let seen: Place | null = null; // an earlier call gave out such a path
  const first = <T>(all: Iterable<T>, of: (x: T) => Place | null | undefined): Place | null => {
    for (const x of all) {
      const found = of(x);
      if (found) return found;
    }
    return null;
  };
  for (const call of withScripts(shellCalls(command, input.tool_name === "PowerShell" ? "ps" : "sh"))) {
    const group = call.group ?? "";
    const name = baseName(call.argv[0] ?? "");
    for (const [, moved] of callsAt([call], folderOf(group), home)) {
      // `cd $X/.claude-manager`: unresolved, but it names the folder.
      const at = moved ?? (/^(?:cd|pushd|chdir|set-location|sl)$/.test(name) ? (call.argv.slice(1).map(byFolderName).find((w) => w !== null) ?? undefined) : undefined);
      folders.set(group, at);
      const byPath = (w: string) => place(value(w), at) ?? first(w.matchAll(/\$\{?(\w+)/g), (m) => held.get(m[1]!));
      const touches = (w: string) => byPath(w) ?? named(w);
      const out = first(call.outs, touches);
      if (out) return kept(out);
      const words = [...ownWords(call), ...call.ins];
      const hit = first(words, touches);
      const toFile = call.outs.some((w) => !/^\/dev\/(?:null|stdout|stderr|tty|fd\/\d+)$/.test(w));
      if (hit && toFile && (name === "echo" || name === "printf")) return kept(hit); // a script that names the store
      for (const w of call.raw) {
        const [, variable, set] = /^(\w+)=(.+)$/.exec(w) ?? [];
        const found = variable && touches(set!);
        if (found) held.set(variable, found);
      }
      if (hit && (name === "for" || name === "select")) held.set(call.argv[1] ?? "", hit);
      const inside = at === undefined ? null : place(at);
      if (seen && runsStdin(call)) return kept(seen);
      seen ??= inside ?? (PATTERNS.test(name) ? first(words, byPath) : toFile && call.docs ? null : hit);
      if (!call.argv.length || reads(call.argv)) continue;
      if (seen && call.raw.some((w) => baseName(w) === "xargs")) return kept(seen);
      const written = hit ?? inside;
      if (written && !(name === "cp" && copiesOut(call.argv.slice(1), touches))) return kept(written);
    }
  }
  return null;
}

const KEPT: Record<Kept, { rule: string; reason: string }> = {
  store: {
    rule: "agent:tool-store",
    reason: "claude-manager: the tool store, and the install record its guard rests on, are never written directly. Read it with `cat` or `jq`; to change a tool, give the need to the toolsmith, who uses `claude-manager tools propose`.",
  },
  config: {
    rule: "agent:app-config",
    reason: "claude-manager: the app's config.json is never written directly. Change a setting with `claude-manager config set <key> <value>` or the app operations, which check who may change what; read the file with `cat` or `jq`.",
  },
  browser: {
    rule: "agent:browser-answers",
    reason: "claude-manager: these files hold the owner's answers to a browser's questions; only the owner answers, in the dashboard. Close or change a browser with claude-manager's browser commands; stop this step and report it.",
  },
};
export const storeDeny = (row: string, kept: Kept): PolicyResult => ({ decision: "deny", row, cap: null, ...KEPT[kept] });
