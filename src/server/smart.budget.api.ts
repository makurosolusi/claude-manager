import type { Database } from "bun:sqlite";
import { budgetStateOf } from "../commands/dashboard.budget.tick.ts";
import { configEtag } from "../config/config.apply.ts";
import { loadConfig, configPath } from "../config/config.store.ts";
import { smartSettings, type SmartSettings } from "../config/config.smart.ts";
import type { BudgetState } from "../host/host.types.ts";
import { readText } from "../install/install.target.ts";

// GET /api/budget and the shared "smart" view. Spend comes straight from the database, so it works read-only and with the host down.
// Spend counts only manager sessions (host/state.json ids plus any id with its own limit), the same as the dashboard tick.

export interface BudgetView {
  state: BudgetState;
  settings: SmartSettings["budget"];
  override: SmartSettings["budgetOverride"];
  /** Full resolved settings (routing, plan guard) and the config etag to send back as If-Match on PUT /api/smart. */
  smart: SmartSettings;
  etag: string;
  warnings: string[];
}

/** A save whose view could not be read afterwards: the save stands, the page loads the view again. */
export interface SavedOnly { state?: undefined; pushed: false; warnings: string[] }

/** Reads the config fresh (never cached across midnight) and computes the view. */
export async function budgetView(db: Database, now: Date): Promise<BudgetView> {
  const [config, text] = await Promise.all([loadConfig(), readText(configPath())]);
  const { settings: smart, warnings } = smartSettings(config, now);
  return { state: budgetStateOf(db, smart, now), settings: smart.budget, override: smart.budgetOverride, smart, etag: configEtag(text), warnings };
}
