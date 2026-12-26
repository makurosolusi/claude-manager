// v0.7.0 Smart wire types (PLAN/15): budget state. Split out of host.types.ts, which re-exports them.

/** Budget level (PLAN/15): `paused` at PAUSE, `runaway` at RUNAWAY. */
export type BudgetLevel = "ok" | "paused" | "runaway";
/** Spend vs limits, computed by the dashboard and pushed to the host (`budget.state`); limits already include today's override. */
export interface BudgetState {
  level: BudgetLevel;
  spentTodayUsd: number;
  limitTodayUsd: number;
  /** Keyed by manager id; `limitTodayUsd` unset = no per-manager limit (the global one still applies). */
  perManager: Record<string, { level: BudgetLevel; spentTodayUsd: number; limitTodayUsd?: number }>;
  /** Set while the global budget is off: the daily guide in USD. Crossing it raises one notice a day, nothing is paused. */
  guideUsd?: number;
  /** Set while the global weekly limit is used up. Display only: `level` already carries the pause. */
  weekUsedUp?: true;
  /** When the owner himself pressed "+$5 for today" last, today (ISO); unset when he did not. */
  pressedAt?: string;
  /** ISO time it was computed. */
  at: string;
}
