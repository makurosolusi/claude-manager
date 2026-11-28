import type { Config } from "./config.store.ts";
import {
  BUDGET_USD_RANGE, OVERRIDE_USD_RANGE, TRIAGE_CAP_RANGE, localDate, smartDefaults,
  type ManagerBudget, type RoutingMode, type SmartSettings, type TriageMode,
} from "./config.smart.ts";

// Validation of `config.smart`; re-exported by config.smart.ts. Only used inside functions, so the import cycle is safe.

const ROUTING: readonly unknown[] = ["auto", "saver", "off"] satisfies RoutingMode[];
const TRIAGE: readonly unknown[] = ["off", "shadow", "auto"] satisfies TriageMode[];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Resolves `config.smart`: out-of-range numbers clamp, anything else invalid falls back to the default with a warning;
 * an override dated other than today (local) reads as none. Never throws.
 */
export function smartSettings(config: Partial<Config>, now = new Date()): { settings: SmartSettings; warnings: string[] } {
  const settings = smartDefaults();
  const warnings: string[] = [];
  const raw = config.smart as unknown;
  if (raw === undefined) return { settings, warnings };
  if (!isObj(raw)) return { settings, warnings: ["smart: must be an object; using the defaults"] };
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

  const b = raw.budget;
  if (b !== undefined && !isObj(b)) bad("budget", "must be an object");
  else if (b) {
    if (b.enabled !== undefined) typeof b.enabled === "boolean" ? (settings.budget.enabled = b.enabled) : bad("budget.enabled", "must be a boolean");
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
      if (extra !== undefined) settings.budgetOverride = { date: o.date, extraUsd: extra };
    } // another day: the override has reset (no warning, it is the normal case)
  }

  const t = raw.triage;
  if (t !== undefined && !isObj(t)) bad("triage", "must be an object");
  else if (t) {
    if (t.mode !== undefined) TRIAGE.includes(t.mode) ? (settings.triage.mode = t.mode as TriageMode) : bad("triage.mode", 'must be "off", "shadow" or "auto"');
    if (t.dailyCap !== undefined) {
      const cap = Number.isInteger(t.dailyCap) ? num("triage.dailyCap", t.dailyCap, TRIAGE_CAP_RANGE) : (bad("triage.dailyCap", "must be an integer"), undefined);
      if (cap !== undefined) settings.triage.dailyCap = cap;
    }
  }
  return { settings, warnings };
}
