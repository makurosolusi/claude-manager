import type { Database } from "bun:sqlite";
import { dayStart, evaluateBudget, weekWindowStart, type BudgetSpend } from "../budget/budget.eval.ts";
import { smartSettings } from "../config/config.smart.ts";
import { loadConfig, type Config } from "../config/config.store.ts";
import { spendBySessions, totalSpend } from "../db/budget.repository.ts";
import { hostCall, HostDownError } from "../host/host.client.ts";
import { loadState } from "../host/host.state.ts";
import type { BudgetState, HostCall } from "../host/host.types.ts";

export interface BudgetTickDeps {
  /** Never starts the host (`hostCall` only connects). */
  call: (req: HostCall) => Promise<unknown>;
  /** Manager ids in host/state.json; a record id is its claude session id (forks have their own). */
  managerIds: () => string[];
  loadConfig: () => Promise<Partial<Config>>;
}

const DEFAULTS: BudgetTickDeps = {
  call: (req) => hostCall(req),
  managerIds: () => loadState().managers.map((m) => m.id),
  loadConfig,
};

/** Today's and this week's (rolling 7 local days) spend, globally and for each of `ids`. */
export function budgetSpend(db: Database, ids: string[], now: Date): BudgetSpend {
  const [day, week] = [dayStart(now), weekWindowStart(now)];
  const today = spendBySessions(db, ids, day);
  const weekly = spendBySessions(db, ids, week);
  return {
    totalToday: totalSpend(db, day), totalWeek: totalSpend(db, week),
    perManager: Object.fromEntries(ids.map((id) => [id, { today: today[id] ?? 0, week: weekly[id] ?? 0 }])),
  };
}

/**
 * Sync-loop step (after sync): computes spend, evaluates the budget and pushes it to the host (`budget.state`). Skipped
 * read-only. A down host is skipped silently (it keeps its last state); anything else comes back as one sync warning.
 * With the budget off, `limitTodayUsd` is sent as 0, which the host reads as "no limit".
 */
export async function budgetTick(db: Database, readOnly: boolean, now = new Date(), deps: Partial<BudgetTickDeps> = {}): Promise<string | null> {
  if (readOnly) return null;
  const d = { ...DEFAULTS, ...deps };
  try {
    const { settings } = smartSettings(await d.loadConfig(), now);
    const evaluated = evaluateBudget(budgetSpend(db, d.managerIds(), now), settings, now);
    const state: BudgetState = settings.budget.enabled ? evaluated : { ...evaluated, limitTodayUsd: 0 };
    await d.call({ verb: "budget.state", args: { state } });
    return null;
  } catch (err) {
    if (err instanceof HostDownError) return null;
    return `budget: ${(err as Error).message}`;
  }
}
