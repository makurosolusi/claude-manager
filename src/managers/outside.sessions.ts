import type { LiveSession } from "../server/dashboard.types.ts";
import { titleText } from "../control/message.mark.ts";
import { isManagerAgent } from "./manager.kind.ts";

/** Without `claude agents`, a session is offered a plain resume only after this much silence. */
export const QUIET_RESUME_MS = 10 * 60 * 1000;

export type ContinueOption = "resume" | "fork";
export type OutsideStatus = "busy" | "waiting" | "idle" | "unknown";

/** One row of `claude agents --json` (fields seen on 2.1.332; all optional because the format is not a contract). */
export interface AgentEntry {
  id?: string;
  sessionId?: string;
  pid?: number;
  cwd?: string;
  kind?: string;
  name?: string;
  status?: string;
  state?: string;
  waitingFor?: unknown;
  startedAt?: number;
  /** Ground-truth scan only (live.claudes.ts): the agent the process runs as (argv, registry or settings). */
  agent?: string | null;
  /** Ground-truth scan only: last real activity (transcript line or registry status change), ISO. */
  lastActivity?: string;
  /** Ground-truth scan only: the session was guessed from the cwd's newest transcript, not named by the registry or argv. */
  guessed?: boolean;
}

export interface OutsideSession {
  sessionId: string;
  title: string | null;
  cwd: string | null;
  /** Where we learned about it. */
  source: "live" | "agents" | "both";
  /** True when `claude agents` lists it (some process holds the session). */
  alive: boolean;
  status: OutsideStatus;
  /** Short id for `claude attach` / `claude stop`, when `claude agents` gave one. */
  agentId: string | null;
  lastTs: string | null;
  /** Preferred first. Never a plain resume while another process holds the session (it would be two writers, spec 6.3). */
  continueOptions: ContinueOption[];
  /** The session's main agent (transcript agent-setting); null when unknown (not in the db, or none set). */
  mainAgent: string | null;
  /** The sessions table has a row for it, so a null `mainAgent` means none was set (a plain session), not "not indexed yet". */
  recorded?: true;
  /** "manager" when `mainAgent` is the manager preset or an installed main agent; else a plain session. */
  kind: "manager" | "session";
  /** Background workers still running (heartbeats: working, waiting-shell, stalled); 0 here, the service counts them. */
  workers: number;
  /** Bot types of its running workers (heartbeats); filled by the service, absent here. */
  bots?: string[];
  /** Spend today in USD (workers included); filled by the service from the sessions table, absent when unknown. */
  todayUsd?: number;
  /** The live process holding it, when the scan found one. */
  pid?: number;
  /**
   * The peer address Claude Code's SendMessage accepts: the session's name in its pid registry (`<folder>-<2 hex>`, unique
   * per live session; seen on 2.1.337, where the name is also the file's `messagingSocketPath` owner). Only for a live process.
   */
  peer?: string;
  /** Name of the division its agent (`<id>-manager`) runs for; absent for Default and plain agents. Filled by the service. */
  division?: string;
}

/** What the sessions table knows of a session the live window did not return (it was idle for a while). */
export type KnownAgent = { title: string | null; project_cwd: string | null; main_agent: string | null; last_ts: string | null };

/** A title without a command's mark (Claude's title or the session name can start with it); null when nothing is left. */
const cleanTitle = (t: string | null | undefined): string | null => (t ? titleText(t).trim() || null : null);

function statusOf(a: AgentEntry): OutsideStatus {
  if (a.status === "busy") return "busy";
  if (a.status === "waiting" || a.waitingFor != null || a.state === "blocked") return "waiting";
  return a.status === "idle" ? "idle" : "unknown";
}

function quietFor(lastTs: string | null, now: number): boolean {
  const t = lastTs ? Date.parse(lastTs) : NaN;
  return Number.isFinite(t) && now - t >= QUIET_RESUME_MS;
}

/**
 * Sessions the host does not own, for the read-only "Other live sessions" list (spec 6.5, Take over is not in v0.6.0).
 * `agentsJson` is null when `claude agents` is unavailable. `owned` ids are excluded.
 */
export function outsideSessions(
  live: readonly (LiveSession & { main_agent?: string | null })[],
  agentsJson: readonly AgentEntry[] | null,
  owned: Iterable<string>,
  now: number = Date.now(),
  mainAgents: readonly string[] = [],
  forgotten: Readonly<Record<string, string>> = {},
  known: Readonly<Record<string, KnownAgent>> = {},
): OutsideSession[] {
  const kindOf = (agent: string | null): OutsideSession["kind"] =>
    isManagerAgent(agent) || (agent !== null && mainAgents.includes(agent)) ? "manager" : "session";
  const skip = new Set(owned);
  const agents = new Map<string, AgentEntry>();
  for (const a of agentsJson ?? []) if (typeof a?.sessionId === "string" && a.sessionId) agents.set(a.sessionId, a);

  const rows = new Map<string, OutsideSession>();
  for (const s of live) {
    if (skip.has(s.id)) continue;
    const a = agents.get(s.id);
    const alive = a !== undefined;
    const gone = forgotten[s.id]; // a manager the owner forgot is listed again only once it runs or writes again
    if (gone && !alive && !(s.last_ts && Date.parse(s.last_ts) > Date.parse(gone))) continue;
    // Alive: fork only. Not alive with `claude agents`: resume is safe. Without it: resume only after 10 quiet minutes.
    const canResume = agentsJson ? !alive : quietFor(s.last_ts, now);
    rows.set(s.id, {
      sessionId: s.id,
      title: cleanTitle(s.title ?? a?.name),
      cwd: s.project_cwd ?? a?.cwd ?? null,
      source: alive ? "both" : "live",
      alive,
      status: a ? statusOf(a) : "unknown",
      agentId: a?.id ?? null,
      lastTs: a?.lastActivity ?? s.last_ts ?? null,
      continueOptions: canResume ? ["resume", "fork"] : ["fork"],
      mainAgent: a?.agent ?? s.main_agent ?? null,
      recorded: true, // the live window is read from the sessions table
      kind: kindOf(a?.agent ?? s.main_agent ?? null),
      workers: 0,
      ...(typeof a?.pid === "number" ? { pid: a.pid } : {}),
      ...(a?.name ? { peer: a.name } : {}),
    });
  }
  for (const [id, a] of agents) {
    if (skip.has(id) || rows.has(id)) continue;
    // Held by a process but idle past the live window: the transcript's agent-setting still says whether it is a manager.
    const k = known[id];
    rows.set(id, {
      sessionId: id,
      title: cleanTitle(k?.title ?? a.name),
      cwd: a.cwd ?? k?.project_cwd ?? null,
      source: "agents",
      alive: true,
      status: statusOf(a),
      agentId: a.id ?? null,
      lastTs: a.lastActivity ?? (typeof a.startedAt === "number" ? new Date(a.startedAt).toISOString() : k?.last_ts ?? null),
      continueOptions: ["fork"],
      mainAgent: a.agent ?? k?.main_agent ?? null,
      ...(k ? { recorded: true as const } : {}),
      kind: kindOf(a.agent ?? k?.main_agent ?? null),
      workers: 0,
      ...(typeof a.pid === "number" ? { pid: a.pid } : {}),
      ...(a.name ? { peer: a.name } : {}),
    });
  }
  // Newest first, so a manager and a plain session interleave by activity; rows without a time go last.
  const at = (r: OutsideSession) => (r.lastTs ? Date.parse(r.lastTs) : 0);
  return [...rows.values()].sort((a, b) => at(b) - at(a));
}
