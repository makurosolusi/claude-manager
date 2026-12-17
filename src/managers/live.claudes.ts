import { isClaude } from "../machine/orphans.ts";
import type { PsRow } from "../machine/process.scan.ts";
import type { AgentEntry } from "./outside.sessions.ts";

// Ground truth for "which Claude Code sessions run right now" (managers v3): the OS process table, joined with Claude
// Code's own pid registry (`<claudeDir>/sessions/<pid>.json`) and the transcripts. `claude agents --json` reads the same
// registry but reports a background shell as "busy" and gives no activity time, so a session idle for a day showed as
// Working. Pure: the I/O lives in live.claudes.scan.ts.

/** A session counts as Working when its transcript or registry moved this recently. */
export const WORKING_WINDOW_MS = 2 * 60_000;
/**
 * A registry "busy" (a turn in progress) is trusted for this long without any transcript line; past it the turn is
 * taken as stale (a hung or killed hook).
 */
// ponytail: fixed cap; a long silent sub-agent run past 30 min reads Idle (its workers still show), read hooks if that matters
export const OPEN_TURN_MAX_MS = 30 * 60_000;
/** A registry file whose start time is further than this from the process's start belongs to an earlier process with the same pid. */
export const START_TOLERANCE_MS = 60_000;

/** One `<claudeDir>/sessions/<pid>.json`, the fields used (the format is Claude Code's, not a contract: all optional). */
export interface RegistryEntry {
  pid?: number;
  sessionId?: string;
  cwd?: string;
  startedAt?: number;
  agent?: string;
  name?: string;
  status?: string;
  statusUpdatedAt?: number;
}

/** What the pure join needs besides the rows; each is a lookup the scan fills from disk. */
export interface LiveInputs {
  procs: readonly PsRow[];
  registry: readonly RegistryEntry[];
  now: number;
  /** Working directory of a process the registry doesn't know (lsof / procfs); null when unreadable. */
  cwdOf: (pid: number) => string | null;
  /** Time (ms) of the last user or assistant line of a session's transcript; null without one. */
  lastActivity: (sessionId: string) => number | null;
  /** Newest transcript of `cwd` written at or after `sinceMs` and not in `taken`; null when none. */
  newestSession: (cwd: string, sinceMs: number, taken: ReadonlySet<string>) => string | null;
  /** The `agent` key the project/user settings give a plain `claude` started in `cwd`; null when none. */
  settingsAgent: (cwd: string) => string | null;
}

/** A live session, as AgentEntry plus what the list needs; `status` is already normalized. */
export type LiveClaude = AgentEntry & { pid: number; sessionId: string; cwd: string; agent: string | null; lastActivity: string; status: "busy" | "waiting" | "idle" };

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** `claude <subcommand>` processes are tools, not sessions. */
const SUBCOMMANDS = new Set(["agents", "mcp", "update", "doctor", "attach", "stop", "config", "install", "plugin", "setup-token", "migrate-installer", "api-key", "auth", "auto-mode", "accept-program", "gateway", "import", "logs", "purge", "respawn", "rm", "kill", "ultrareview", "upgrade", "plugins"]);
const WAITING = new Set(["waiting", "blocked", "needs_input", "permission"]);

const tokens = (command: string) => command.split(/\s+/).filter(Boolean);

/** Value of `--flag v` or `--flag=v` among `names`; null when absent. */
function flag(args: readonly string[], names: readonly string[]): string | null {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    for (const n of names) {
      if (a === n && args[i + 1] && !args[i + 1]!.startsWith("-")) return args[i + 1]!;
      if (a.startsWith(`${n}=`)) return a.slice(n.length + 1) || null;
    }
  }
  return null;
}

/** The argv after the claude binary; null for a non-session process (print mode, a subcommand). */
export function sessionArgs(command: string): string[] | null {
  const args = tokens(command).slice(1);
  if (args.includes("-p") || args.includes("--print")) return null;
  const first = args.find((a) => !a.startsWith("-"));
  return first && SUBCOMMANDS.has(first) && args.indexOf(first) === 0 ? null : args;
}

const iso = (ms: number) => new Date(ms).toISOString();

/** Busy/waiting/idle from the registry status and real activity; never "busy" from a stale status alone. */
export function liveStatus(regStatus: string | undefined, lastMs: number, now: number): LiveClaude["status"] {
  const quiet = now - lastMs;
  if (regStatus && WAITING.has(regStatus)) return "waiting";
  if (quiet < WORKING_WINDOW_MS || (regStatus === "busy" && quiet < OPEN_TURN_MAX_MS)) return "busy";
  return "idle";
}

/**
 * Live interactive Claude Code sessions: one per running `claude` process (a wrapper like `envman … -- claude` is its
 * parent and is not itself counted), mapped to its current session, agent and activity.
 */
export function liveClaudes(x: LiveInputs): LiveClaude[] {
  const byPid = new Map<number, RegistryEntry>();
  for (const r of x.registry) if (typeof r.pid === "number") byPid.set(r.pid, r);
  const procs = x.procs.filter((p) => !p.stat.startsWith("Z") && isClaude(p.command));
  const taken = new Set<string>();
  const pending: { p: PsRow; args: string[]; start: number; reg: RegistryEntry | null }[] = [];
  for (const p of procs) {
    const args = sessionArgs(p.command);
    if (!args) continue;
    const start = x.now - p.ageSec * 1000;
    const r = byPid.get(p.pid);
    // pid reuse: a registry file of an earlier process with this pid is ignored.
    const reg = r && typeof r.sessionId === "string" && UUID.test(r.sessionId) && (typeof r.startedAt !== "number" || Math.abs(r.startedAt - start) < START_TOLERANCE_MS) ? r : null;
    if (reg) taken.add(reg.sessionId!);
    pending.push({ p, args, start, reg });
  }
  const out: LiveClaude[] = [];
  for (const { p, args, start, reg } of pending) {
    const cwd = reg?.cwd ?? x.cwdOf(p.pid);
    if (!cwd) continue;
    const asked = flag(args, ["--resume", "-r", "--session-id"]);
    const known = reg?.sessionId ?? (asked && UUID.test(asked) ? asked : null);
    const sessionId = known ?? x.newestSession(cwd, start, taken);
    // ponytail: an unregistered process (older claude) with no transcript yet can't be linked, so it's left out
    if (!sessionId) continue;
    taken.add(sessionId);
    const agent = flag(args, ["--agent"]) ?? reg?.agent ?? x.settingsAgent(cwd);
    const startedAt = reg?.startedAt ?? start;
    const last = Math.max(x.lastActivity(sessionId) ?? 0, reg?.statusUpdatedAt ?? 0, startedAt);
    out.push({
      pid: p.pid, sessionId, cwd, agent, startedAt, lastActivity: iso(last), status: liveStatus(reg?.status, last, x.now),
      ...(reg?.name ? { name: reg.name } : {}),
      // A guess (newest transcript of the cwd) is no proof this process holds the session; heldOutside ignores it.
      ...(known ? {} : { guessed: true }),
    });
  }
  return out;
}
