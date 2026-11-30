// v0.7.0 Smart wire types (PLAN/15): budget state. Split out of host.types.ts, which re-exports them.

/** Budget level (PLAN/15): `warn` at BUDGET_WARN_RATIO (routing forced to saver), `paused` at PAUSE, `runaway` at RUNAWAY. */
export type BudgetLevel = "ok" | "warn" | "paused" | "runaway";
/** Spend vs limits, computed by the dashboard and pushed to the host (`budget.state`); limits already include today's override. */
export interface BudgetState {
  level: BudgetLevel;
  spentTodayUsd: number;
  limitTodayUsd: number;
  /** Keyed by manager id; `limitTodayUsd` unset = no per-manager limit (the global one still applies). */
  perManager: Record<string, { level: BudgetLevel; spentTodayUsd: number; limitTodayUsd?: number }>;
  /** Set while the global budget is off: the daily guide in USD. Crossing it raises one notice a day, nothing is paused. */
  guideUsd?: number;
  /** ISO time it was computed. */
  at: string;
}
