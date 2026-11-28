// v0.7.0 "Smart" settings (PLAN/15 §3): routing, plan guard, budget and triage. Stored raw under `smart` in config.json,
// resolved by `smartSettings` (config.smart.check.ts), which clamps and never throws.

/** `auto` downgrades built-in subagents unless the Agent call names a model; `saver` (forced at budget warn) also refuses upgrades. */
export type RoutingMode = "auto" | "saver" | "off";
/** `shadow` records verdicts but never acts; `auto` needs an explicit owner action (never set by the host itself). */
export type TriageMode = "off" | "shadow" | "auto";

export interface ManagerBudget {
  dailyUsd?: number;
  weeklyUsd?: number;
}

export interface SmartBudget {
  enabled: boolean;
  /** Global daily limit across all managers. */
  dailyUsd: number;
  /** Global weekly limit; unset = none. */
  weeklyUsd?: number;
  /** Keyed by manager id; set from the UI. */
  perManager: Record<string, ManagerBudget>;
}

/** The owner's "+$5 today": `date` is the local YYYY-MM-DD it applies to; on any other day it reads as no override. */
export interface BudgetOverride {
  date: string;
  extraUsd: number;
}

export interface SmartSettings {
  routing: RoutingMode;
  /** Plan-mode guard (mechanism per PLAN/14). */
  planGuard: boolean;
  budget: SmartBudget;
  budgetOverride: BudgetOverride;
  triage: { mode: TriageMode; dailyCap: number };
}

/** Spend / limit ratios: warn switches routing to saver, pause stops at the end of the turn, runaway interrupts. */
export const BUDGET_WARN_RATIO = 0.8;
export const BUDGET_PAUSE_RATIO = 1.0;
export const BUDGET_RUNAWAY_RATIO = 1.5;
/** One owner override step, added to today's limit. */
export const BUDGET_OVERRIDE_STEP_USD = 5;
/** Auto triage is only offered after this many shadow decisions at this agreement with the owner. */
export const TRIAGE_AUTO_MIN_DECISIONS = 50;
export const TRIAGE_AUTO_MIN_AGREEMENT = 0.95;
/** Default and per-day cap of triage model calls. */
export const TRIAGE_DAILY_CAP = 200;

export const DEFAULT_DAILY_BUDGET_USD = 20;
/** Inclusive bounds for every USD limit (global and per manager) and for the override. */
export const BUDGET_USD_RANGE = [0.5, 10_000] as const;
export const OVERRIDE_USD_RANGE = [0, 1_000] as const;
export const TRIAGE_CAP_RANGE = [1, 10 * TRIAGE_DAILY_CAP] as const;

/** Fresh defaults (new objects each call, so no shared mutable state). */
export const smartDefaults = (): SmartSettings => ({
  routing: "auto",
  planGuard: true,
  budget: { enabled: true, dailyUsd: DEFAULT_DAILY_BUDGET_USD, perManager: {} },
  budgetOverride: { date: "", extraUsd: 0 },
  triage: { mode: "shadow", dailyCap: TRIAGE_DAILY_CAP },
});

/** Local calendar date YYYY-MM-DD (the override resets at local midnight). */
export function localDate(now: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** The override after one more "+$5 today" tap: stacks on today's, starts over on a new day; capped at the override max. */
export function nextBudgetOverride(current: BudgetOverride, now: Date): BudgetOverride {
  const date = localDate(now);
  const base = current.date === date ? current.extraUsd : 0;
  return { date, extraUsd: Math.min(OVERRIDE_USD_RANGE[1], base + BUDGET_OVERRIDE_STEP_USD) };
}

/** Whether the UI may offer switching triage to auto (it never switches itself). */
export const triageAutoEligible = (decisions: number, agreement: number): boolean =>
  decisions >= TRIAGE_AUTO_MIN_DECISIONS && agreement >= TRIAGE_AUTO_MIN_AGREEMENT;

export { smartSettings } from "./config.smart.check.ts";
