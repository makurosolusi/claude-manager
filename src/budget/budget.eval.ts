import { BUDGET_PAUSE_RATIO, BUDGET_RUNAWAY_RATIO, BUDGET_WARN_RATIO, localDate, type SmartSettings } from "../config/config.smart.ts";
import type { BudgetLevel, BudgetState } from "../host/host.types.ts";

/** USD spent today and in the rolling 7-day week (`weekWindowStart`), globally and per manager (from `totalSpend` / `spendBySessions`). */
export interface BudgetSpend {
  totalToday: number;
  totalWeek: number;
  perManager: Record<string, { today: number; week: number }>;
}

const RANK: Record<BudgetLevel, number> = { ok: 0, warn: 1, paused: 2, runaway: 3 };
const worst = (...levels: BudgetLevel[]): BudgetLevel => levels.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), "ok");

/** Local midnight of `now`'s day, as an ISO (UTC) timestamp comparable with `requests.ts`. */
export function dayStart(now: Date): string {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
}

/** "Week" is the 7 local days ending today (PLAN/15 §4.3). */
export const WEEK_DAYS = 7;

/** Local midnight 6 days before `now`: the start of the rolling 7-day week, as an ISO (UTC) timestamp. */
export function weekWindowStart(now: Date): string {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - (WEEK_DAYS - 1)).toISOString();
}

/** Level of `spent` against `limit`; no (or non-positive) limit reads as ok. */
export function levelOf(spent: number, limit: number | undefined): BudgetLevel {
  if (limit === undefined || !(limit > 0)) return "ok";
  const ratio = spent / limit;
  if (ratio >= BUDGET_RUNAWAY_RATIO) return "runaway";
  if (ratio >= BUDGET_PAUSE_RATIO) return "paused";
  return ratio >= BUDGET_WARN_RATIO ? "warn" : "ok";
}

/**
 * Pure budget evaluation. Today's override (when dated today) is added to every daily limit. A manager's level is the worst of its own
 * daily and weekly limits and the global level (the global limit applies to everyone); the overall level is the worst of all.
 * an unsaved `enabled` switches off the global limit only (a manager's own limits still apply); a saved `enabled: false` switches off everything.
 */
export function evaluateBudget(spend: BudgetSpend, settings: SmartSettings, now: Date): BudgetState {
  const { budget, budgetOverride } = settings;
  const extra = budgetOverride.date === localDate(now) ? budgetOverride.extraUsd : 0;
  const on = budget.enabled;
  const limitToday = budget.dailyOff ? 0 : budget.dailyUsd + extra; // 0 = no daily limit
  const globalLevel = on ? worst(levelOf(spend.totalToday, limitToday),levelOf(spend.totalWeek, budget.weeklyUsd)) : "ok";

  const perManager: BudgetState["perManager"] = {};
  let level = globalLevel;
  for (const [id, s] of Object.entries(spend.perManager)) {
    const own = budget.perManager[id];
    // Off for good: no limit may travel with the state, or the host would still cap this manager's turns by it.
    const limit = own?.dailyUsd === undefined || budget.perManagerOff ? undefined : own.dailyUsd + extra;
    // A per-manager limit is an explicit choice, so it holds even while the global budget is off.
    const mine = budget.perManagerOff ? "ok" : worst(levelOf(s.today, limit), levelOf(s.week, own?.weeklyUsd), globalLevel);
    perManager[id] = { level: mine, spentTodayUsd: s.today, ...(limit === undefined ? {} : { limitTodayUsd: limit }) };
    level = worst(level, mine);
  }
  return { level, spentTodayUsd: spend.totalToday, limitTodayUsd: limitToday, perManager, at: now.toISOString() };
}
