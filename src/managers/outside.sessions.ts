import type { LiveSession } from "../server/dashboard.types.ts";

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
}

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
  live: readonly LiveSession[],
  agentsJson: readonly AgentEntry[] | null,
  owned: Iterable<string>,
  now: number = Date.now(),
): OutsideSession[] {
  const skip = new Set(owned);
  const agents = new Map<string, AgentEntry>();
  for (const a of agentsJson ?? []) if (typeof a?.sessionId === "string" && a.sessionId) agents.set(a.sessionId, a);

  const rows = new Map<string, OutsideSession>();
  for (const s of live) {
    if (skip.has(s.id)) continue;
    const a = agents.get(s.id);
    const alive = a !== undefined;
    // Alive: fork only. Not alive with `claude agents`: resume is safe. Without it: resume only after 10 quiet minutes.
    const canResume = agentsJson ? !alive : quietFor(s.last_ts, now);
    rows.set(s.id, {
      sessionId: s.id,
      title: s.title ?? a?.name ?? null,
      cwd: s.project_cwd ?? a?.cwd ?? null,
      source: alive ? "both" : "live",
      alive,
      status: a ? statusOf(a) : "unknown",
      agentId: a?.id ?? null,
      lastTs: s.last_ts ?? null,
      continueOptions: canResume ? ["resume", "fork"] : ["fork"],
    });
  }
  for (const [id, a] of agents) {
    if (skip.has(id) || rows.has(id)) continue;
    rows.set(id, {
      sessionId: id,
      title: a.name ?? null,
      cwd: a.cwd ?? null,
      source: "agents",
      alive: true,
      status: statusOf(a),
      agentId: a.id ?? null,
      lastTs: typeof a.startedAt === "number" ? new Date(a.startedAt).toISOString() : null,
      continueOptions: ["fork"],
    });
  }
  return [...rows.values()];
}
