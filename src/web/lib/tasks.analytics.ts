// Pure helpers of the Tasks analytics strip and drawer: roles grouped with their models, the one-line summary, readable times.
import type { RoleStats, TaskAnalytics } from "../../tasks/tasks.types.ts";

const MIN_PER_HOUR = 60;
const MIN_PER_DAY = 24 * MIN_PER_HOUR;

/** One model's row under its role. */
export type ModelStats = Omit<RoleStats, "role">;

/** A role with run-weighted totals and its models (most runs first). */
export interface RoleGroup extends ModelStats {
  role: string;
  models: ModelStats[];
}

/** Runs-weighted mean of `pick` over the rows that have it; null when none has. */
function weighted(rows: readonly RoleStats[], pick: (r: RoleStats) => number | null): number | null {
  let sum = 0;
  let runs = 0;
  for (const r of rows) {
    const v = pick(r);
    if (v == null) continue;
    sum += v * r.runs;
    runs += r.runs;
  }
  return runs ? sum / runs : null;
}

/** Success % of `verified` out of `runs`, one decimal, as the host computes it; null without runs. */
const pct = (verified: number, runs: number): number | null => (runs ? Math.round((1000 * verified) / runs) / 10 : null);

/** The per role and model rows grouped by role, roles and models with 0 runs left out, most runs first (then by name). */
export function groupRoles(rows: readonly RoleStats[]): RoleGroup[] {
  const by = new Map<string, RoleStats[]>();
  for (const r of rows) if (r.runs > 0) by.set(r.role, [...(by.get(r.role) ?? []), r]);
  const groups = [...by].map(([role, list]): RoleGroup => {
    const sum = (k: "runs" | "verified" | "failed" | "bounced") => list.reduce((n, r) => n + r[k], 0);
    const runs = sum("runs");
    const verified = sum("verified");
    return {
      role, model: null, runs, verified, failed: sum("failed"), bounced: sum("bounced"), successPct: pct(verified, runs),
      avgTokens: weighted(list, (r) => r.avgTokens), avgMin: weighted(list, (r) => r.avgMin),
      models: list.map(({ role: _role, ...m }) => m).sort((a, b) => b.runs - a.runs || (a.model ?? "").localeCompare(b.model ?? "")),
    };
  });
  return groups.sort((a, b) => b.runs - a.runs || a.role.localeCompare(b.role));
}

/** What the collapsed strip says: tasks, bounces, overall success, summed work minutes and tokens (null when unknown). */
export interface AnalyticsSummary { tasks: number; bounces: number; runs: number; successPct: number | null; workMin: number | null; tokens: number | null }

export function summaryOf(a: TaskAnalytics): AnalyticsSummary {
  const roles = groupRoles(a.roles);
  const runs = roles.reduce((n, r) => n + r.runs, 0);
  const known = <K extends "workMin" | "tokens">(k: K) => {
    const vals = a.tasks.map((t) => t[k]).filter((v): v is number => v != null);
    return vals.length ? vals.reduce((n, v) => n + v, 0) : null;
  };
  return {
    tasks: a.tasks.length, bounces: a.tasks.reduce((n, t) => n + t.bounces, 0), runs,
    successPct: pct(roles.reduce((n, r) => n + r.verified, 0), runs), workMin: known("workMin"), tokens: known("tokens"),
  };
}

/** The task the owner sent back most often in the window (the first on a tie), or null when none was sent back. */
export function mostBounced(a: Pick<TaskAnalytics, "tasks">): { id: number; bounces: number } | null {
  let best: { id: number; bounces: number } | null = null;
  for (const t of a.tasks) if (t.bounces > 0 && (!best || t.bounces > best.bounces)) best = { id: t.id, bounces: t.bounces };
  return best;
}

/** "1 of 2 runs passed": the runs a person can count, not a percentage over a handful of them. */
export const passedText = (successPct: number, runs: number): string => `${Math.round((successPct * runs) / 100)} of ${runs} ${runs === 1 ? "run" : "runs"} passed`;

/** "—", "<1m", "45m", "2h 5m", "3d 4h": minutes as a person reads them. */
export function humanMin(min: number | null | undefined): string {
  if (min == null || !Number.isFinite(min)) return "—";
  if (min < 1) return "<1m";
  const m = Math.round(min);
  if (m < MIN_PER_HOUR) return `${m}m`;
  if (m < MIN_PER_DAY) return m % MIN_PER_HOUR ? `${Math.floor(m / MIN_PER_HOUR)}h ${m % MIN_PER_HOUR}m` : `${m / MIN_PER_HOUR}h`;
  const h = Math.floor((m % MIN_PER_DAY) / MIN_PER_HOUR);
  return h ? `${Math.floor(m / MIN_PER_DAY)}d ${h}h` : `${Math.floor(m / MIN_PER_DAY)}d`;
}
