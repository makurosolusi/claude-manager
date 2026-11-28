// v0.7.0 Smart wire types (PLAN/15): budget state, triage verdicts and stats. Split out of host.types.ts, which re-exports them.

/** Budget level (PLAN/15): `warn` at BUDGET_WARN_RATIO (routing forced to saver), `paused` at PAUSE, `runaway` at RUNAWAY. */
export type BudgetLevel = "ok" | "warn" | "paused" | "runaway";
/** Spend vs limits, computed by the dashboard and pushed to the host (`budget.state`); limits already include today's override. */
export interface BudgetState {
  level: BudgetLevel;
  spentTodayUsd: number;
  limitTodayUsd: number;
  /** Keyed by manager id; `limitTodayUsd` unset = no per-manager limit (the global one still applies). */
  perManager: Record<string, { level: BudgetLevel; spentTodayUsd: number; limitTodayUsd?: number }>;
  /** ISO time it was computed. */
  at: string;
}

/** The triage verdict on one approval (PLAN/15 §5); "allow" only acts when the approval was eligible and triage mode is "auto". */
export interface ApprovalTriage {
  verdict: "allow" | "ask";
  reason: string;
  at: string;
  flags?: string[];
}

/** Result of `triage.stats`; `agreement` is 0..1, 0 with no decisions. */
export interface TriageStatsResult {
  decisions: number;
  agreement: number;
  /** ISO time of the first counted decision; null before any. */
  since: string | null;
  /** Triage model calls and their cost since local midnight (`ApprovalTriager.today()`). */
  today: { calls: number; spentUsd: number };
}
