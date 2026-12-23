import type { Config } from "./config.store.ts";
import {
  BUDGET_USD_RANGE, OVERRIDE_USD_RANGE, localDate, smartDefaults,
  type ManagerBudget, type RoutingMode, type SmartSettings,
} from "./config.smart.ts";

// Validation of `config.smart`; re-exported by config.smart.ts. Only used inside functions, so the import cycle is safe.

const ROUTING: readonly unknown[] = ["auto", "saver", "off"] satisfies RoutingMode[];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Resolves `config.smart`: out-of-range numbers clamp, anything else invalid falls back to the default with a warning;
 * an override dated other than today (local) reads as none. Never throws. `notices` are info lines (a removed key that is
 * accepted and ignored), not problems with the value.
 */
export function smartSettings(config: Partial<Config>, now = new Date()): { settings: SmartSettings; warnings: string[]; notices: string[] } {
  const settings = smartDefaults();
  const warnings: string[] = [];
  const notices: string[] = [];
  const raw = config.smart as unknown;
  if (raw === undefined) return { settings, warnings, notices };
  if (!isObj(raw)) return { settings, warnings: ["smart: must be an object; using the defaults"], notices };
  // Triage was removed in 2.0.0: an old config still carries the key, so it loads and the key is ignored.
  if (raw.triage !== undefined) notices.push("smart.triage is no longer used (approval triage was removed in 2.0.0); ignoring it");
  const bad = (key: string, why: string) => warnings.push(`smart.${key}: ${why}; using the default`);
  /** A clamped number, or undefined (with a warning) when not a finite number. */
  const num = (key: string, v: unknown, [min, max]: readonly [number, number]): number | undefined => {
    if (typeof v !== "number" || !Number.isFinite(v)) { bad(key, "must be a number"); return undefined; }
    const c = Math.min(max, Math.max(min, v));
    if (c !== v) warnings.push(`smart.${key}: ${v} is outside ${min}-${max}; clamped to ${c}`);
    return c;
  };

  if (raw.routing !== undefined) ROUTING.includes(raw.routing) ? (settings.routing = raw.routing as RoutingMode) : bad("routing", 'must be "auto", "saver" or "off"');
  if (raw.planGuard !== undefined) typeof raw.planGuard === "boolean" ? (settings.planGuard = raw.planGuard) : bad("planGuard", "must be a boolean");

  const g = raw.goOn;
  if (g !== undefined && !isObj(g)) bad("goOn", "must be an object");
  else if (g) for (const k of ["afterAdd", "newDay"] as const) if (g[k] !== undefined) typeof g[k] === "boolean" ? (settings.goOn[k] = g[k]) : bad(`goOn.${k}`, "must be a boolean");

  const b = raw.budget;
  if (b !== undefined && !isObj(b)) bad("budget", "must be an object");
  else if (b) {
    if (b.enabled !== undefined) typeof b.enabled === "boolean" ? (settings.budget.enabled = b.enabled) : bad("budget.enabled", "must be a boolean");
    // A saved choice keeps its meaning: no `enabled` key + a saved global limit is a limit the owner set (pauses); a saved false turns every pause off. Old derived keys (perManagerOff, dailyOff, dailySaved) are never read.
    // Any saved limit (global or per manager) counts as on. Without a saved daily limit the global daily one is 0 = none, so a weekly-only or per-manager-only config adds no $20 limit.
    const savedPer = isObj(b.perManager) && Object.values(b.perManager).some((m) => isObj(m) && [m.dailyUsd, m.weeklyUsd].some((v) => v !== undefined && v !== null));
    if (b.enabled === undefined && (savedPer || [b.dailyUsd, b.weeklyUsd].some((v) => v !== undefined && v !== null))) {
      settings.budget.enabled = true;
      if (b.dailyUsd === undefined || b.dailyUsd === null) settings.budget.dailyUsd = 0;
    }
    if (b.dailyUsd !== undefined) settings.budget.dailyUsd = num("budget.dailyUsd", b.dailyUsd, BUDGET_USD_RANGE) ?? settings.budget.dailyUsd;
    if (b.weeklyUsd !== undefined && b.weeklyUsd !== null) {
      const w = num("budget.weeklyUsd", b.weeklyUsd, BUDGET_USD_RANGE);
      if (w !== undefined) settings.budget.weeklyUsd = w;
    }
    if (b.perManager !== undefined && !isObj(b.perManager)) bad("budget.perManager", "must be an object");
    else for (const [id, m] of Object.entries(b.perManager ?? {})) {
      if (!isObj(m)) { bad(`budget.perManager.${id}`, "must be an object"); continue; }
      const out: ManagerBudget = {};
      for (const k of ["dailyUsd", "weeklyUsd"] as const) {
        if (m[k] === undefined || m[k] === null) continue;
        const v = num(`budget.perManager.${id}.${k}`, m[k], BUDGET_USD_RANGE);
        if (v !== undefined) out[k] = v;
      }
      if (out.dailyUsd !== undefined || out.weeklyUsd !== undefined) settings.budget.perManager[id] = out;
    }
  }

  const o = raw.budgetOverride;
  if (o !== undefined && o !== null) {
    if (!isObj(o) || typeof o.date !== "string" || !DATE_RE.test(o.date)) bad("budgetOverride", "must be { date: YYYY-MM-DD, extraUsd }");
    else if (o.date === localDate(now)) {
      const extra = num("budgetOverride.extraUsd", o.extraUsd, OVERRIDE_USD_RANGE);
      const pressed = typeof o.pressedAt === "string" && Number.isFinite(Date.parse(o.pressedAt)) ? { pressedAt: o.pressedAt } : {};
      if (extra !== undefined) settings.budgetOverride = { date: o.date, extraUsd: extra, ...pressed };
    } // another day: the override has reset (no warning, it is the normal case)
  }

  return { settings, warnings, notices };
}
