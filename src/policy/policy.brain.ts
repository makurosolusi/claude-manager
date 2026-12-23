import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { RUNTIMES } from "./policy.runs.secret.ts";
import { baseName, type Call, type Dialect, shellCalls } from "./policy.shell.ts";
import { callsApi, cliWords, isBrainStore, MOVERS, READERS, underState } from "./policy.three.ts";
import { callsAt, moveTo } from "./policy.telegram.ts";
import type { HookInput, PolicyResult } from "./policy.types.ts";

// "Owner's rules" are followed by every manager, so only the owner's own click makes one (T-1152). The CLI knows an agent by its env,
// which a command can clear, so the hook denies, for every agent and at every protection level: a pin; any `brain` write whose
// command takes that env away; and a direct write to the files the rules rest on (BRAIN_STORES). A manager's own `brain add`, edits,
// proposals, import and search are free. A script or inline code is read too. Hook fast path: light imports only.
// Limits (a seat belt, not a sandbox): a name or path built at run time, a compiled program, a script over SCRIPT_MAX or one that another
// script starts, a link to the folder used by a shell, and a program that outlives the call (a cron job, an edited login file).

const SHELLS = ["Bash", "Monitor", "PowerShell"];
const PINS = ["pin", "move"];
const NOTE_WRITES = ["add", "edit", "import", "rm", "done", ...PINS];
const SUBCOMMANDS = [...NOTE_WRITES, "list", "search", "export"];
/** `app change` operations on the notes: the first is the owner's decision, the others only when the agent's env is gone. */
const DECIDES_OP = "brain.candidate";
const WRITE_OPS = ["brain.undo", "brain.merge"];
/** What `callerOf` (control.caller.ts) knows an agent by. */
const AGENT_ENV = /CLAUDECODE|CLAUDE_CODE_SESSION_ID|CLAUDE_MANAGER_HOST_SESSION/i;
/** Programs that set or unset a variable for the rest of the line. */
const ENV_SETTERS = new Set(["unset", "export", "declare", "typeset", "readonly", "local", "set", "remove-item", "ri"]);
/** Programs that start their command in another env: another user, machine, terminal or time. */
const ESCAPES = new Set(["sudo", "su", "doas", "pkexec", "ssh", "launchctl", "systemd-run", "osascript", "crontab", "at", "batch", "tmux", "screen", "login", "docker", "wsl", "start-process", "saps"]);
/** Programs that run none of their words and change no file they name; `find` may do both. */
const QUIET = new Set([...READERS, "gh", "glab", "test", "[", "[[", "sort", "cut", "uniq", "cmp", "comm", "strings", "tar", "zip", "md5", "md5sum", "shasum", "sha256sum", "cksum", "readlink", "realpath", "basename", "dirname", "open"]);
QUIET.delete("find");
/** Programs that write only their last word. */
const COPIERS = new Set(["cp", "rsync", "scp", "ditto", "install", "copy-item", "cpi", "copy"]);
const REMOVERS = new Set(["rm", "rmdir", "unlink", "del", "erase", "rd", "remove-item", "ri"]);
const SH_RE = /^(?:(?:ba|z|da|k|fi|c|tc)?sh|pwsh|powershell)$/;
const CLI_RE = /claude-manager|cli\.(?:ts|js|mjs)\b/;
/** An option that gives an interpreter its code: `python3 -c`, `node -e`, `bun -p`, `deno eval`; `-` is code on stdin. */
const INLINE_RE = /^-\w*[cepE]$|^--(?:eval|print)$|^eval$|^-$/;

// The same calls inside code or text that a shell is fed, where the words may be quoted, split by commas or both.
const PIN_TEXT = /\bbrain[\s'",\\]+(?:pin|move)\b|\bbrain\.candidate\b/;
const PIN_OPTION = /(?<![\w-])--pin\b/;
const WRITE_TEXT = /\bbrain[\s'",\\]+(?:add|edit|import|rm|done)\b|\bbrain\.(?:undo|merge)\b/;
const LOSES_TEXT = /\benv(?:iron)?\b|\bunset\b|CLAUDECODE|CLAUDE_CODE_SESSION_ID|CLAUDE_MANAGER_HOST_SESSION|\b(?:sudo|su|ssh|launchctl|osascript|crontab|tmux|screen)\b/i;
const STORE_TEXT = /\.claude-manager['",\s\\/]+(?:brain['",\s\\/]+_(?:global|learn)\.json|tasks['",\s\\/]+tasks\.db)/i;
/** A word that may name one of those files or their folder; spares the others the path work. */
const MAY_STORE = /_global|_learn|tasks|brain|\.claude-manager|[*?[{$~]/i;
const GLOBAL_API_RE = /\/api\/brain\/_global(?![\w-])/;

/** Largest script read; a bigger one is not read. */
const SCRIPT_MAX = 512 * 1024;
/** How deep a script that runs a script, or a command line inside a word, is followed. */
const DEPTH_MAX = 3;

const isCli = (c: Call) => cliWords(c.argv) !== null;
const isQuiet = (c: Call) => QUIET.has(baseName(c.argv[0] ?? "")) && !c.raw.some((w) => baseName(w) === "xargs");
const isSet = (c: Call) => c.argv.length === 0 || ENV_SETTERS.has(baseName(c.argv[0]!)) || /^\$env:/i.test(c.argv[0]!);
const plain = (words: string[]) => words.filter((w) => !w.startsWith("-"));
const lastPart = (file: string) => file.slice(file.lastIndexOf("/") + 1);

/** `brain`'s own words change what only the owner may, or, with the agent's env `lost`, change notes in his name. */
function ownerOnly([sub = "", ...rest]: string[], lost: boolean): boolean {
  const end = rest.indexOf("--");
  const options = end < 0 ? rest : rest.slice(0, end);
  if (options.includes("--help") || options.includes("-h")) return false;
  if (PINS.includes(sub) || !SUBCOMMANDS.includes(sub)) return true; // the second: a word the shell fills in
  return (sub === "add" && options.includes("--pin")) || (lost && NOTE_WRITES.includes(sub));
}

/** The words in front of a command take the agent's env away: `env -i`, `env -u CLAUDECODE`, `CLAUDECODE=`, `exec -c`, `sudo`, `ssh`. */
function dropsEnv(before: string[]): boolean {
  const names = before.map(baseName);
  return before.some((w) => AGENT_ENV.test(w)) || names.some((n) => ESCAPES.has(n))
    || (names.includes("env") && before.some((w) => /^-[a-z]*[iS]|^-$|^--(?:ignore|split)/.test(w))) || (names.includes("exec") && before.some((w) => /^-\w*c/.test(w)));
}

/** One call's words, and the command lines inside them (`ssh box '…'`), hold an `ownerOnly` call. `bound`: names that stand for `claude-manager brain`. */
function forgesByCli(c: Call, lost: boolean, bound: ReadonlySet<string>, depth = 0): boolean {
  if (isQuiet(c)) return false;
  const { raw } = c;
  const at = raw.findIndex((w, i) => (w === "brain" || bound.has(w.replace(/^\$\{?(\w+)\}?$/, "$1"))) && (SUBCOMMANDS.includes(raw[i + 1] ?? "") || /^[$`{]/.test(raw[i + 1] ?? "")));
  if (at >= 0 && ownerOnly(raw.slice(at + 1), lost || dropsEnv(raw.slice(0, at)))) return true;
  const op = raw.findIndex((w, i) => raw[i - 1] === "change" && (w === DECIDES_OP || WRITE_OPS.includes(w)));
  if (op >= 0 && (raw[op] === DECIDES_OP || lost || dropsEnv(raw.slice(0, op)))) return true;
  if (depth === DEPTH_MAX || isCli(c)) return false; // the CLI's other words are text: a note, a reason
  const lines = raw.filter((w) => /\s/.test(w) && w.includes("brain"));
  if (!lines.length) return false;
  const without = lost || dropsEnv(raw.filter((w) => !/\s/.test(w)));
  return lines.some((w) => shellCalls(w.replace(/^\w+=/, "")).some((n) => forgesByCli(n, without, bound, depth + 1)));
}

/** One call run in `cwd` writes, moves or removes a file of BRAIN_STORES. `named`: the line put such a path in a variable. */
function writesStore(c: Call, cwd: string | undefined, named: boolean): boolean {
  const store = (word: string): boolean => {
    if (!MAY_STORE.test(word)) return false;
    const w = word.replace(/^[\w-]+=(?=.)/, "").replace(/^file:(?:\/\/)?([^?]*).*$/, "$1");
    return isBrainStore(w, cwd) || (w.startsWith("$") && (/_(?:global|learn)\.json|tasks\.db/.test(w) || (named && /^\$\{?\w+\}?$/.test(w))));
  };
  const folder = (word: string) => MAY_STORE.test(word) && /^(?:brain|tasks)?$/i.test(underState(word, cwd) ?? "-");
  if (c.outs.some(store)) return true;
  const name = baseName(c.argv[0] ?? "");
  const args = c.argv.slice(1);
  if (c.argv.length === 0 || isQuiet(c) || isCli(c)) return false;
  if (callsApi(name, c.argv) && c.argv.some((w) => GLOBAL_API_RE.test(w))) return true;
  if (name === "sqlite3" && (args.some((w) => /^--?readonly$|[?&](?:mode=ro|immutable=1)\b/.test(w)))) return false;
  if (name === "find") return args.some((w) => /^-(?:delete|exec|execdir|ok|okdir)$/.test(w)) && args.some((w) => store(w) || folder(w));
  if ((name === "sed" && !args.some((w) => /^-\w*i|^--in-place/.test(w))) || (/^[gmn]?awk$/.test(name) && !args.includes("inplace"))) return false;
  if (COPIERS.has(name)) {
    const to = args.findIndex((w) => w === "-t" || w === "--target-directory");
    const dest = to >= 0 ? args[to + 1] : plain(args).at(-1);
    return dest !== undefined && (store(dest) || folder(dest));
  }
  return args.some((w) => store(w) || (/\s/.test(w) && STORE_TEXT.test(w))) || ((MOVERS.has(name) || REMOVERS.has(name)) && args.some(folder));
}

/** Code, or text a shell is fed, that holds such a call or names such a file. */
const codeForges = (text: string, lost: boolean): boolean =>
  STORE_TEXT.test(text) || (CLI_RE.test(text) && (PIN_TEXT.test(text) || (WRITE_TEXT.test(text) && (lost || LOSES_TEXT.test(text) || PIN_OPTION.test(text)))));

/** The call runs text of the command line itself: a shell or interpreter reading stdin, inline code, `xargs`, `$(…)`, or a file (`written`) the line just wrote. */
function runsText(c: Call, written: ReadonlySet<string>): boolean {
  const [head = "", ...args] = c.argv;
  const name = baseName(head);
  if (head === "$()" || c.raw.some((w) => baseName(w) === "xargs")) return true;
  const files = plain(args);
  if ([head, ...files].some((w) => w && written.has(lastPart(w))) && !isQuiet(c) && name !== "tee") return true;
  if (name === "source" || name === ".") return args[0] === "$()";
  if (SH_RE.test(name)) return files.length === 0 && !c.raw.some((w) => /^-[a-z]*c$/.test(w));
  return RUNTIMES.test(name) && (files.length === 0 || args.some((w) => INLINE_RE.test(w)));
}

/** The script files a call runs, as it names them; a test run's are not scripts. */
function scriptsOf(c: Call): string[] {
  const [head = "", ...args] = c.argv;
  const name = baseName(head);
  if (!head || isQuiet(c) || isCli(c)) return [];
  const files = plain(args);
  if (SH_RE.test(name)) return [...(c.raw.some((w) => /^-[a-z]*c$/.test(w)) ? [] : files.slice(0, 1)), ...c.ins];
  if (name === "source" || name === ".") return files.slice(0, 1);
  if (RUNTIMES.test(name)) return [...(files[0] === "test" ? [] : files[0] === "run" ? files.slice(1, 2) : files.slice(0, 1)), ...c.ins];
  return /[\\/]/.test(head) ? [head] : [];
}

/** A script's text; null for none: missing, too big or a compiled program. */
function readScript(path: string | undefined): string | null {
  if (!path) return null;
  try {
    const s = statSync(path);
    if (!s.isFile() || s.size > SCRIPT_MAX) return null;
    const text = readFileSync(path, "utf8");
    return text.includes("\0") ? null : text;
  } catch {
    return null; // not a file this hook can read, so an ordinary word (a known limit, as above)
  }
}

/** A command line, or a shell script's text, that makes or forges an owner's rule. `lost`: it runs without the agent's env already. */
function forges(command: string, dialect: Dialect, cwd: string | undefined, lost = false, depth = 0): boolean {
  const calls = shellCalls(command, dialect);
  const home = process.env.HOME || homedir();
  const sets = calls.filter(isSet);
  const gone = lost || sets.some((c) => c.raw.some((w) => AGENT_ENV.test(w)));
  const values = calls.filter((c) => isSet(c) || baseName(c.argv[0]!) === "alias").flatMap((c) => c.raw).flatMap((w) => /^(\w+)=([^]+)$/.exec(w)?.slice(1, 3) as [string, string] | undefined ?? []);
  const bound = new Set<string>();
  let named = false;
  for (let i = 0; i < values.length; i += 2) {
    const [name, value] = [values[i]!, values[i + 1]!];
    if (CLI_RE.test(value) && /\sbrain\s*$/.test(value)) bound.add(name);
    named ||= MAY_STORE.test(value) && isBrainStore(value, cwd);
  }
  for (const [c, at] of callsAt(calls, cwd, home)) {
    if (forgesByCli(c, gone, bound) || writesStore(c, at, named)) return true;
    if (depth === DEPTH_MAX) continue;
    for (const file of scriptsOf(c)) {
      const text = readScript(moveTo(file, at, home));
      if (text === null) continue;
      const without = gone || dropsEnv(c.raw.slice(0, Math.max(0, c.raw.indexOf(file))));
      const code = RUNTIMES.test(baseName(c.argv[0]!)) || /^#!.*\b(?:python|node|bun|deno|ruby|perl|osascript)/.test(text);
      if (code ? codeForges(text, without) : forges(text, "sh", at, without, depth + 1)) return true;
    }
  }
  const written = new Set(calls.flatMap((c) => [...c.outs, ...(baseName(c.argv[0] ?? "") === "tee" ? plain(c.argv.slice(1)) : [])]).map(lastPart));
  return calls.some((c) => runsText(c, written)) && codeForges(command, gone);
}

/** True when a shell tool call pins a note, writes one as the owner, or writes the files behind the owner's rules. */
export function forgesOwnerRule(input: HookInput, cwd: string | undefined): boolean {
  const ti = input.tool_input && typeof input.tool_input === "object" && !Array.isArray(input.tool_input) ? (input.tool_input as Record<string, unknown>) : {};
  if (!SHELLS.includes(String(input.tool_name)) || typeof ti.command !== "string") return false;
  return forges(ti.command, input.tool_name === "PowerShell" ? "ps" : "sh", cwd);
}

/** The deny for `forgesOwnerRule` and for an Edit or Write to those files, on every protection level; nothing lifts it. */
export const ownerRuleDeny = (row: string): PolicyResult => ({
  decision: "deny", row, cap: null, rule: "agent:owner-rules",
  reason: "claude-manager: only the owner pins a note or writes one in his own name, with a click on the Brain page, and the files behind his notes are not written directly. " +
    "Your own notes stay open to you: `claude-manager brain add \"<text>\"`, `claude-manager brain add --global \"<text>\"` (it waits for him), `brain edit`, `brain search`; read with `brain list` or `sqlite3 -readonly`. Go on without this step.",
});
