import type { Database } from "bun:sqlite";
import { evaluateBudget } from "../budget/budget.eval.ts";
import { budgetSpend } from "../commands/dashboard.budget.tick.ts";
import { configEtag } from "../config/config.apply.ts";
import { loadConfig, configPath } from "../config/config.store.ts";
import { smartSettings, type SmartSettings } from "../config/config.smart.ts";
import type { BudgetState } from "../host/host.types.ts";
import { readText } from "../install/install.target.ts";

// GET /api/budget and the shared "smart" view. Spend comes straight from the database, so it works read-only and with the host down.
// Per-manager spend here covers only managers with their own limit; the host's pushed state remains the enforcement source.

export interface BudgetView {
  state: BudgetState;
  settings: SmartSettings["budget"];
  override: SmartSettings["budgetOverride"];
  /** Full resolved settings (routing, plan guard, triage) and the config etag to send back as If-Match on PUT /api/smart. */
  smart: SmartSettings;
  etag: string;
  warnings: string[];
}

/** The current budget state for resolved settings (same spend window as the dashboard tick: today and the rolling 7 days). */
export const budgetState = (db: Database, settings: SmartSettings, now: Date): BudgetState =>
  evaluateBudget(budgetSpend(db, Object.keys(settings.budget.perManager), now), settings, now);

/** Reads the config fresh (never cached across midnight) and computes the view. */
export async function budgetView(db: Database, now: Date): Promise<BudgetView> {
  const [config, text] = await Promise.all([loadConfig(), readText(configPath())]);
  const { settings: smart, warnings } = smartSettings(config, now);
  return { state: budgetState(db, smart, now), settings: smart.budget, override: smart.budgetOverride, smart, etag: configEtag(text), warnings };
}
