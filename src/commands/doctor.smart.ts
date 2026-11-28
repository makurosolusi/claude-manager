import { evaluateBudget } from "../budget/budget.eval.ts";
import { smartSettings, triageAutoEligible } from "../config/config.smart.ts";
import type { Config } from "../config/config.store.ts";
import { openDb } from "../db/db.schema.ts";
import type { TriageStatsResult } from "../host/host.types.ts";
import { checkMod, MOD_MIN_CLAUDE_VERSION } from "../mod/mod.install.ts";
import { claudeVersionAtLeast } from "../policy/policy.hook.ts";
import { budgetManagerIds, budgetSpend } from "./dashboard.budget.tick.ts";
import type { RoutingCheck } from "./doctor.routing.ts";
import { fetchTriageStats } from "./triage.command.ts";

/** Seams for tests. */
export interface SmartCheckDeps {
  now?: Date;
  mod?: () => string | null;
  runVersion?: () => Promise<string | null>;
  /** Today's budget level; defaults to the database. */
  level?: () => string;
  stats?: () => Promise<TriageStatsResult | null>;
}

const dbLevel = (config: Partial<Config>, now: Date) => () => {
  const { settings } = smartSettings(config, now);
  const db = openDb();
  try {
    return evaluateBudget(budgetSpend(db, budgetManagerIds(settings), now), settings, now).level;
  } finally {
    db.close();
  }
};

/** The v0.7.0 Smart section of `doctor`: mod, claude version, plan guard, budget, triage and the security-guard note. */
export async function checkSmart(config: Partial<Config>, deps: SmartCheckDeps = {}): Promise<RoutingCheck[]> {
  const now = deps.now ?? new Date();
  const { settings } = smartSettings(config, now);
  const out: RoutingCheck[] = [];

  const modProblem = (deps.mod ?? checkMod)();
  out.push(modProblem === null
    ? { ok: true, label: "mod: installed, hash and file modes match" }
    : { ok: "warn", label: `mod: ${modProblem}; it is reinstalled when the host next starts a manager (or run "claude-manager host start")` });

  const v = await claudeVersionAtLeast(MOD_MIN_CLAUDE_VERSION, deps.runVersion);
  out.push(v.ok === true
    ? { ok: true, label: `claude ${v.version} supports mods (>= ${MOD_MIN_CLAUDE_VERSION})` }
    : { ok: "warn", label: `claude ${v.version ?? "(version unknown)"}: mods need >= ${MOD_MIN_CLAUDE_VERSION}; managers start without the mod (update claude)` });

  out.push(settings.planGuard
    ? { ok: true, label: "plan guard: on" }
    : { ok: "warn", label: "plan guard: off (plan mode can run on an expensive model)" });

  if (settings.budget.enabled) {
    out.push({ ok: true, label: `budget: on, today ${(deps.level ?? dbLevel(config, now))()}` });
    // Only the dashboard's sync loop computes spend (the host just enforces the state it is pushed).
    out.push({ ok: true, label: "Budgets are enforced while the dashboard runs (it refreshes spend every few seconds)" });
  } else out.push({ ok: true, label: "budget: off (no spend limits enforced)" });

  if (settings.triage.mode === "auto") {
    const s = await (deps.stats ?? fetchTriageStats)();
    out.push(s && triageAutoEligible(s.decisions, s.agreement)
      ? { ok: true, label: `triage: auto (${s.decisions} shadow decisions, ${Math.round(s.agreement * 100)}% agreement)` }
      : { ok: "warn", label: `triage: auto but ${s ? "the shadow stats no longer qualify" : "the host is not running, so eligibility cannot be checked"}; set "claude-manager triage mode shadow"` });
  } else out.push({ ok: true, label: `triage: ${settings.triage.mode}` });

  out.push({ ok: true, label: "Plugin security guard not active on this account: claude-manager's mod never registers permission hooks" });
  return out;
}
