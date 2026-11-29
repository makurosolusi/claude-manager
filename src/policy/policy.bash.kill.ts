// Kill floor (PLAN/18 §8.4): stopping the host, a manager, a dashboard or any Claude Code process from the shell is host
// control. Hook fast path: no `kill` word means no file read and no `ps` spawn.
import { readdirSync, readFileSync } from "node:fs";
import { hostPidPath, hostStatePath } from "../host/host.paths.ts";
import { dashboardsDir } from "../server/dashboard.registry.ts";

/** `ps` lookups are bounded so a hung `ps` can't stall the hook; a timeout fails safe. */
export const KILL_PS_TIMEOUT_MS = 300;
/** Process names a pattern kill must not target: they match the host, managers, dashboards and MCP servers. */
const RUNTIME_NAMES = ["node", "bun", "bunx"];
/** Words that pass the command position on; a kill word anywhere after one is the command (`sudo -u x kill`, `xargs -n 1 kill`). */
const PREFIXES = new Set([
  "sudo", "doas", "env", "nohup", "command", "exec", "builtin", "xargs", "nice", "ionice", "stdbuf", "chrt", "taskset", "time", "timeout",
  "setsid", "then", "do", "else", "!", "{",
]);
const KILLERS = ["kill", "pkill", "killall"];
/** Commands that pick processes by name: `pkill`/`killall`, and `pgrep` as a kill feeder. */
const MATCHERS = ["pkill", "killall", "pgrep"];
/** Signal names (`-term`, `-sigusr1`), lowercased like the command. */
const SIGNALS = new Set(("hup int quit ill trap abrt emt fpe kill bus segv sys pipe alrm term urg stop tstp cont chld ttin ttou io xcpu xfsz " +
  "vtalrm prof winch info usr1 usr2 pwr stkflt poll iot").split(" "));
const isSignal = (s: string) => /^\d+$/.test(s) || SIGNALS.has(s.replace(/^sig/, ""));
/** The only short flags (alone or clustered) a pkill/killall/pgrep may carry: `-x -n -o -i -I -l -a -c -e -q`, lowercased. */
const SAFE_FLAGS_RE = /^-[xnoilaceq]+$/;
/** A regex metacharacter: the pattern can match names it doesn't spell (`c.aude`, `cl.*`). */
const REGEX_META_RE = /[.*+?^$|()[\]{}\\]/;
/** A `kill` pid: digits, an optional `+`, surrounding blanks allowed (a quoted `" 123 "`). */
const PID_RE = /^\s*\+?\d+\s*$/;
const baseName = (w: string) => w.slice(w.lastIndexOf("/") + 1);
const SEPARATORS = new Set([";", "&", "|", "(", ")", "<", ">", "`", "\n"]);
const ASSIGN_RE = /^[a-z_]\w*=/;
/** `claude`, `claude-manager`, the native installer's `.../claude/versions/<v>`, or a script of the npm package. */
const CLAUDE_CMD_RE = /^(?:\S*\/)?claude(?:-manager)?(?:\s|$)|\/claude\/versions\/|@anthropic-ai\/claude-code|claude-manager/;

/** Shell-ish split of `cmd` into command segments of words; quotes group words, a quoted word with spaces is re-read as a command (`sh -c '...'`). */
export function segments(cmd: string): string[][] {
  const out: string[][] = [];
  let seg: string[] = [];
  let word = "";
  let quote: string | null = null;
  let inWord = false;
  const endWord = () => {
    if (inWord) {
      seg.push(word);
      if (/\s/.test(word)) out.push(...segments(word));
    }
    word = "";
    inWord = false;
  };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]!;
    if (quote) {
      if (c === quote) quote = null;
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      inWord = true;
    } else if (c === "\\" && i + 1 < cmd.length) {
      word += cmd[++i];
      inWord = true;
    } else if (SEPARATORS.has(c) || /\s/.test(c)) {
      endWord();
      if (SEPARATORS.has(c) && seg.length) (out.push(seg), (seg = []));
    } else {
      word += c;
      inWord = true;
    }
  }
  endWord();
  if (seg.length) out.push(seg);
  return out;
}

type Call = { base: string; args: string[]; fed: boolean };

/**
 * The program name and its arguments, after env assignments and launcher words; null for an empty segment. Behind a
 * launcher word any later kill word is the command, since launcher flags may take a value (`nice -n 5 kill`, `xargs -I {}
 * kill {}`); `fed` = an `xargs` hands it its arguments. A non-kill command behind a launcher may be misread; harmless here.
 */
function commandOf(ws: string[]): Call | null {
  const lead = ws.findIndex((w) => !ASSIGN_RE.test(w));
  if (lead >= 0 && PREFIXES.has(baseName(ws[lead]!))) {
    const k = ws.findIndex((w, j) => j > lead && (KILLERS.includes(baseName(w)) || baseName(w) === "pgrep"));
    if (k >= 0) return { base: baseName(ws[k]!), args: ws.slice(k + 1), fed: ws.slice(lead, k).some((w) => baseName(w) === "xargs") };
  }
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i]!;
    const base = baseName(w);
    if (ASSIGN_RE.test(w) || w.startsWith("-") || PREFIXES.has(base) || (/^\d/.test(w) && ws[i - 1] === "timeout")) continue;
    return { base, args: ws.slice(i + 1), fed: false };
  }
  return null;
}

const namesClaudeOrRuntime = (args: string[]) => args.some((a) => a.includes("claude") || RUNTIME_NAMES.includes(a));

/**
 * Name patterns of a pkill/killall/pgrep call, or null when an argument selects processes some other way (`-f`, `-P`,
 * `-u`, `-g`, `-s` sid, `-t`, `-v`, `-F`, a regex flag, any long option but `--signal`): an allowlist, so a flag value is
 * never read as a name. Signals pass: `-9`, `-term`, `-sigusr1`, `--signal x`, and `-s x` for killall only.
 */
function matchPatterns(base: string, args: string[]): string[] | null {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--") return [...out, ...args.slice(i + 1)];
    if (!a.startsWith("-")) out.push(a);
    else if (a === "--signal" || (a === "-s" && base === "killall")) {
      if (!isSignal(args[++i] ?? "")) return null;
    } else if (a.startsWith("--signal=")) {
      if (!isSignal(a.slice("--signal=".length))) return null;
    } else if (!isSignal(a.slice(1)) && !SAFE_FLAGS_RE.test(a)) return null;
  }
  return out;
}

/**
 * Pids a `kill` call names, "all" for `-1`, `0` or a negative pid (a process group), or "unknown" for an argument that
 * is not an option, a pid, a `%job` or a `$` expansion (expansions are left to the uncertainty rules).
 */
function killPids(args: string[]): number[] | "all" | "unknown" {
  const pids: number[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "-s" || a === "-n") i++;
    else if (a === "-1" || (i > 0 && /^-\d+$/.test(a))) return "all";
    else if (PID_RE.test(a)) {
      const pid = Number(a);
      if (pid === 0) return "all";
      pids.push(pid);
    } else if (!/^[-%$]/.test(a)) return "unknown";
  }
  return pids;
}

const readOr = <T>(read: () => T, fallback: T): T => {
  try {
    return read();
  } catch {
    return fallback; // missing or broken state: the `ps` check below still sees Claude processes
  }
};

/** Host pid, manager record pids and dashboard registry pids; never throws. */
export function protectedPids(): Set<number> {
  const out = new Set<number>();
  out.add(Number(readOr(() => readFileSync(hostPidPath(), "utf8").trim(), "")));
  const managers = readOr(() => (JSON.parse(readFileSync(hostStatePath(), "utf8")) as { managers?: { pid?: unknown }[] }).managers ?? [], []);
  for (const m of Array.isArray(managers) ? managers : []) if (typeof m?.pid === "number") out.add(m.pid);
  for (const name of readOr(() => readdirSync(dashboardsDir()), [] as string[])) if (/^\d+\.json$/.test(name)) out.add(Number.parseInt(name, 10));
  return out;
}

/** Commands of `pids` (pid -> command line), or null when `ps` failed or timed out. */
export type PsLookup = (pids: number[]) => Map<number, string> | null;

export const psLookup: PsLookup = (pids) => {
  const r = readOr(
    () => Bun.spawnSync(["ps", "-o", "pid=,command=", "-p", pids.join(",")], { stdout: "pipe", stderr: "ignore", timeout: KILL_PS_TIMEOUT_MS, env: { PATH: "/usr/bin:/bin", LC_ALL: "C" } }),
    null,
  );
  // `ps -p` exits 1 when a pid is gone and still prints the others; anything else (spawn error, timeout, signal) fails safe.
  if (!r || (r.exitCode !== 0 && r.exitCode !== 1)) return null;
  const out = new Map<number, string>();
  for (const line of r.stdout.toString().split("\n")) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m) out.set(Number(m[1]), m[2]!);
  }
  return out;
};

/** Pids whose process name matches `pattern` (case-insensitive), or null when `pgrep` failed or timed out. */
export type PgrepLookup = (pattern: string) => number[] | null;

export const pgrepLookup: PgrepLookup = (pattern) => {
  const r = readOr(
    () => Bun.spawnSync(["pgrep", "-i", "--", pattern], { stdout: "pipe", stderr: "ignore", timeout: KILL_PS_TIMEOUT_MS, env: { PATH: "/usr/bin:/bin", LC_ALL: "C" } }),
    null,
  );
  if (!r || (r.exitCode !== 0 && r.exitCode !== 1)) return null; // 1 = no match; anything else fails safe
  return r.stdout.toString().split("\n").filter((l) => /^\d+$/.test(l.trim())).map(Number);
};

/**
 * True when `cmd` (commit messages stripped, lowercased, quotes kept) stops Claude Code or claude-manager:
 * - `pkill`/`killall`, or `pgrep` feeding a kill, with a `claude` or node/bun argument, a flag off the matchPatterns
 *   allowlist (`-f`, `-P`, `-u`, ...) or a regex metacharacter: such a call can hit a Claude process without spelling it;
 * - the same with plain names whose `pgrep` matches (a substring, a superset of `killall`'s exact match) include a
 *   protected or Claude pid, or whose `pgrep` failed;
 * - `kill` of everything or a process group, a pid-less `kill` fed by `xargs`, a `kill` argument that is no option, pid
 *   or job, or `kill <pid>` of the host, a manager, a dashboard or a process running `claude`/`claude-manager`.
 * `kill %1` and `kill $!` name no pid and are left to the uncertainty rules. `pkill -f "bun run dev"` asks (fail safe).
 * Limit: the `pgrep` check runs at hook time; a matching process started later is not seen.
 */
export function isKillFloor(cmd: string, ps: PsLookup = psLookup, pidsOf: () => Set<number> = protectedPids, pgrep: PgrepLookup = pgrepLookup): boolean {
  if (!cmd.replace(/[\\'"]/g, "").includes("kill")) return false; // unquoted, so `ki''ll` and `k\ill` still count
  const calls = segments(cmd).map(commandOf).filter((c) => c !== null);
  if (!calls.some((c) => KILLERS.includes(c.base))) return false;
  const pids: number[] = [];
  const names: string[] = [];
  for (const { base, args, fed } of calls) {
    if (MATCHERS.includes(base)) {
      const patterns = matchPatterns(base, args);
      if (!patterns || namesClaudeOrRuntime(args) || patterns.some((a) => REGEX_META_RE.test(a))) return true;
      names.push(...patterns);
      continue;
    }
    if (base !== "kill") continue;
    const named = killPids(args);
    if (named === "all" || named === "unknown" || (fed && !named.length)) return true;
    pids.push(...named);
  }
  if (names.length) {
    const matched = pgrep(names.join("|")); // plain names only (no metacharacters), so the alternation is literal
    if (!matched) return true;
    pids.push(...matched);
  }
  if (!pids.length) return false;
  const known = pidsOf();
  if (pids.some((p) => known.has(p))) return true;
  const commands = ps(pids);
  if (!commands) return true;
  return [...commands.values()].some((c) => CLAUDE_CMD_RE.test(c));
}
