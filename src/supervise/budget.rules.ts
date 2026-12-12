// Per-role work-token budgets (calibrated on 49 real workers, plan §11): about each role's observed p90, so 2x only
// catches a real runaway. Work tokens = input + cache creation + output, never cache reads (`workOf`).

export const ROLE_BUDGET_TOKENS: Readonly<Record<string, number>> = {
  coder: 1_000_000, debugger: 1_000_000, architect: 600_000, researcher: 400_000, tester: 500_000,
  reviewer: 250_000, writer: 250_000, steward: 150_000, releaser: 300_000, Explore: 150_000,
};
export const DEFAULT_BUDGET_TOKENS = 500_000;
/** Used / budget at which the manager is alerted, and at which the worker is drained (unless unsafe). */
export const BUDGET_ALERT_FACTOR = 1;
export const BUDGET_DRAIN_FACTOR = 2;

/** The work-token budget of a role (the default for an unknown one). */
export const budgetFor = (role: string): number => ROLE_BUDGET_TOKENS[role] ?? DEFAULT_BUDGET_TOKENS;

export interface BudgetVerdict { level: "ok" | "alert" | "drain"; used: number; budget: number }

/** Where `used` stands against the worker's declared token budget, else its role's. */
export function budgetVerdict(role: string, used: number, declared?: number): BudgetVerdict {
  const budget = declared && declared > 0 ? declared : budgetFor(role);
  const level = used >= budget * BUDGET_DRAIN_FACTOR ? "drain" : used >= budget * BUDGET_ALERT_FACTOR ? "alert" : "ok";
  return { level, used, budget };
}

/** "412k" style size for rows and alert lines. */
export const kTokens = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : `${Math.round(n / 1000)}k`);
