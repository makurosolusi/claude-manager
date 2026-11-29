// Kill floor (PLAN/18 §8.4): stopping the host, a manager, a dashboard or any Claude Code process from the shell is host
// control. Hook fast path: no `kill` word means no file read and no `ps` spawn.
import { commandOf, KILLERS, segments } from "./policy.bash.segments.ts";
import {
  dashboardPids, dashboardSession, hostPids, ownDescendants, pgrepLookup, psLookup, sessionPid, type PgrepLookup, type PsLookup,
} from "./policy.kill.pids.ts";

/** Process names a pattern kill must not target: they match the host, managers, dashboards and MCP servers. */
const RUNTIME_NAMES = ["node", "bun", "bunx"];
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
/** `claude`, `claude-manager`, the native installer's `.../claude/versions/<v>`, or a script of the npm package. */
const CLAUDE_CMD_RE = /^(?:\S*\/)?claude(?:-manager)?(?:\s|$)|\/claude\/versions\/|@anthropic-ai\/claude-code|claude-manager/;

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

/**
 * What the floor looks up; every field is injectable for tests. `self` = the hook's own pid; `sessionId` = the caller's
 * Claude Code session id (`CLAUDE_CODE_SESSION_ID`), null when the env has none.
 */
export interface KillDeps {
  ps: PsLookup;
  hostPids: () => Set<number>;
  dashboardPids: () => Set<number>;
  dashboardSession: (pid: number) => string | null | undefined;
  pgrep: PgrepLookup;
  self: number;
  sessionId: string | null;
}
const LIVE: KillDeps = {
  ps: psLookup, hostPids, dashboardPids, dashboardSession, pgrep: pgrepLookup, self: process.pid, sessionId: process.env.CLAUDE_CODE_SESSION_ID || null,
};

/**
 * True when `cmd` (commit messages stripped, lowercased, quotes kept) stops Claude Code or claude-manager:
 * - `pkill`/`killall`, or `pgrep` feeding a kill, with a `claude` or node/bun argument, a flag off the matchPatterns
 *   allowlist (`-f`, `-P`, `-u`, ...) or a regex metacharacter: such a call can hit a Claude process without spelling it;
 * - the same with plain names whose `pgrep` matches (a substring, a superset of `killall`'s exact match) include a
 *   protected or Claude pid, or whose `pgrep` failed;
 * - `kill` of everything or a process group, a pid-less `kill` fed by `xargs`, a `kill` argument that is no option, pid
 *   or job, or `kill <pid>` of the host, a manager, a dashboard or a process running `claude`/`claude-manager`.
 * Own processes (owner feedback, v1.0.0): plain processes (a bun/node server, a `sleep`) are never guarded, so killing
 * them is fine. Of the guarded ones, only a dashboard the caller's own session started (`ownDescendants` plus
 * `ownDashboard`) is exempt, so an agent stops the QA dashboard it ran; host and manager pids, the session's own
 * `claude-manager mcp`, hooks and nested `claude` stay protected; pkill/killall/pgrep matches are never exempt. A pid
 * `ps -p` does not list (not running) counts as guarded. A bounded `ps -p` checks the commands; only a guarded explicit
 * pid costs the full `ps -ax` for its ancestry. A failed `ps` fails safe.
 * `kill %1` and `kill $!` name no pid and are left to the uncertainty rules. `pkill -f "bun run dev"` asks (fail safe).
 * Limit: the `pgrep` check runs at hook time; a matching process started later is not seen.
 */
export function isKillFloor(cmd: string, deps: Partial<KillDeps> = {}): boolean {
  if (!cmd.replace(/[\\'"]/g, "").includes("kill")) return false; // unquoted, so `ki''ll` and `k\ill` still count
  const calls = segments(cmd).map(commandOf).filter((c) => c !== null);
  if (!calls.some((c) => KILLERS.includes(c.base))) return false;
  const d = { ...LIVE, ...deps };
  const killed: number[] = [];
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
    killed.push(...named);
  }
  let matched: number[] = [];
  if (names.length) {
    const found = d.pgrep(names.join("|")); // plain names only (no metacharacters), so the alternation is literal
    if (!found) return true;
    matched = found;
  }
  const pids = [...killed, ...matched];
  if (!pids.length) return false;
  const fixed = d.hostPids();
  if (pids.some((p) => fixed.has(p))) return true; // never exempt, so no `ps` is needed
  // Cheap `ps -p` first: most kills hit no guarded process, and only a guarded explicit pid needs the full tree.
  const targets = d.ps(pids);
  if (!targets) return true;
  const dashboards = d.dashboardPids();
  // m1: a pid `ps -p` did not list is not running; killing it loses nothing, and a guess about a future pid is unsafe.
  const guarded = (p: number) => !targets.has(p) || dashboards.has(p) || CLAUDE_CMD_RE.test(targets.get(p)!.command);
  if (matched.some(guarded)) return true;
  const hit = killed.filter(guarded);
  if (!hit.length) return false;
  const tree = d.ps();
  const session = tree ? sessionPid(tree, d.self) : null;
  if (!tree || session === null) return true;
  const own = ownDescendants(hit, tree, session);
  return hit.some((p) => !own.has(p) || !ownDashboard(p, tree.get(p)!.command, dashboards, d));
}

/**
 * M7: the only guarded own descendant that may be stopped is a dashboard: in the registry, running `dashboard`, and
 * not registered by another session (`agentSession` vs the caller's `CLAUDE_CODE_SESSION_ID`, when both are known).
 * The session's `claude-manager mcp` server, hooks, a host, managers and nested `claude` stay host control.
 */
function ownDashboard(pid: number, command: string, dashboards: Set<number>, d: KillDeps): boolean {
  if (!dashboards.has(pid) || !/\bdashboard\b/.test(command)) return false;
  const by = d.dashboardSession(pid);
  return by !== undefined && (by === null || !d.sessionId || by === d.sessionId);
}
