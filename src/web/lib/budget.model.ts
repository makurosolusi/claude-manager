import { BUDGET_OVERRIDE_STEP_USD, TRIAGE_AUTO_MIN_AGREEMENT, TRIAGE_CAP_RANGE, TRIAGE_AUTO_MIN_DECISIONS, triageAutoEligible, type SmartSettings } from "../../config/config.smart.ts";
import type { RateLimitEvent, TurnModel } from "../../host/chat.events.ts";
import type { BudgetLevel, BudgetState } from "../../host/host.types.ts";
import type { TriageStats } from "../../server/smart.api.ts";
import type { ToneKey } from "./color.tokens.ts";
import { fmtModel, fmtUsd } from "./format.ts";
import { FAMILY_LABEL, modelFamily, type ModelFamily } from "./model.tier.ts";

// Pure view helpers for the v0.7.0 Smart UI: budget bar, model picker, chips, triage gate and the limits form.

/** What a budget bar needs: the state to show plus the "+$5 today" call. */
export interface BudgetCtl { state: BudgetState; busy: boolean; error: string | null; onOverride: () => void }

export const BUDGET_ROUTE = "/managers/budget";
export const OVERRIDE_LABEL = `+$${BUDGET_OVERRIDE_STEP_USD} today`;
export const LEVEL_TONE: Record<BudgetLevel, ToneKey> = { ok: "success", warn: "warning", paused: "danger", runaway: "danger" };

export const isPaused = (l: BudgetLevel): boolean => l === "paused" || l === "runaway";
/** Level a manager is governed by: its own entry (the worst of its limits and the global one), else the overall level. */
export const levelFor = (s: BudgetState, managerId?: string): BudgetLevel => (managerId && s.perManager[managerId]?.level) || s.level;
export const usedPct = (s: BudgetState): number => (s.limitTodayUsd > 0 ? Math.min(100, Math.round((s.spentTodayUsd / s.limitTodayUsd) * 100)) : 0);
export const todayText = (s: BudgetState): string => `Today ${fmtUsd(s.spentTodayUsd)} of ${fmtUsd(s.limitTodayUsd)}`;
export const levelNote = (l: BudgetLevel): string | null => (l === "warn" ? "Saver mode on" : isPaused(l) ? "Paused by budget" : null);

export interface ModelChoice { value: string | null; label: string; hint: string }
// ponytail: relative hints, not dollars. Pricing lives server-side (pricing.service.ts, per full model id) and is not served to the web.
export const MODEL_CHOICES: readonly ModelChoice[] = [
  { value: "haiku", label: "Haiku", hint: "cheapest" },
  { value: "sonnet", label: "Sonnet", hint: "balanced" },
  { value: "opus", label: "Opus", hint: "strongest" },
  { value: null, label: "Role default", hint: "Opus for managers" },
];
export const isChosen = (c: ModelChoice, current: string | undefined): boolean => (c.value === null ? !current : modelFamily(current ?? "") === c.value);
/** "Opus", "Role default" or the short id of a model outside the three families. */
export function modelLabel(model: string | undefined): string {
  if (!model) return "Role default";
  const f = modelFamily(model);
  return f === "other" ? fmtModel(model) : FAMILY_LABEL[f];
}

/** The last turn's models other than the one the owner chose (unset = Opus for a manager; no guess for other roles). */
export function offModels(models: readonly TurnModel[] | null | undefined, m: { model?: string; agent: string }): TurnModel[] {
  const chosen: ModelFamily | undefined = m.model ? modelFamily(m.model) : m.agent === "manager" ? "opus" : undefined;
  return models && chosen ? models.filter((x) => modelFamily(x.model) !== chosen) : [];
}
/** "ran on Sonnet · $0.08" */
export const offModelText = (off: readonly TurnModel[]): string =>
  `ran on ${[...new Set(off.map((x) => modelLabel(x.model)))].join(", ")} · ${fmtUsd(off.reduce((a, x) => a + x.costUsd, 0))}`;

/** Above this share the rate-limit chip warns. */
export const RATE_WARN_PCT = 80;
const WINDOW_LABEL: Record<string, string> = { five_hour: "5-hour limit", seven_day: "7-day limit" };
/** "5-hour limit 63%" with a tone; null until a reading carries a utilisation. */
export function rateChip(r: RateLimitEvent | null | undefined): { text: string; tone: ToneKey } | null {
  if (!r || r.usedPct === undefined) return null;
  const name = WINDOW_LABEL[r.window] ?? `${r.window.replace(/_/g, " ")} limit`;
  return { text: `${name} ${Math.round(r.usedPct)}%`, tone: r.usedPct > RATE_WARN_PCT ? "warning" : "neutral" };
}

/** Whether triage auto may be offered, and the line that says why not. */
export function triageGate(stats: TriageStats | undefined): { eligible: boolean; text: string } {
  if (!stats) return { eligible: false, text: "Loading triage stats…" };
  if (!stats.available) return { eligible: false, text: "Triage stats are unavailable while the host is down, so auto stays off." };
  const need = `needs ${TRIAGE_AUTO_MIN_DECISIONS} and ${Math.round(TRIAGE_AUTO_MIN_AGREEMENT * 100)}%`;
  return { eligible: triageAutoEligible(stats.decisions, stats.agreement), text: `${stats.decisions} decisions · ${Math.round(stats.agreement * 100)}% agreement — ${need}` };
}

/** "12 calls today · $0.03", or null while the host is down (no count to show). */
export const triageTodayText = (stats: TriageStats | undefined): string | null =>
  stats?.today ? `${stats.today.calls} calls today · ${fmtUsd(stats.today.spentUsd)}` : null;

/** The triage daily cap typed by the owner, rounded and clamped to TRIAGE_CAP_RANGE; null when it is not a number. */
export function clampTriageCap(s: string): number | null {
  const n = Math.round(Number(s));
  if (!s.trim() || !Number.isFinite(n)) return null;
  return Math.min(TRIAGE_CAP_RANGE[1], Math.max(TRIAGE_CAP_RANGE[0], n));
}

type Limits = SmartSettings["budget"];
export interface LimitsDraft { dailyUsd: string; weeklyUsd: string; perManager: Record<string, { dailyUsd: string; weeklyUsd: string }> }
const txt = (n: number | undefined): string => (n === undefined ? "" : String(n));
export const draftOf = (b: Limits): LimitsDraft => ({
  dailyUsd: txt(b.dailyUsd),
  weeklyUsd: txt(b.weeklyUsd),
  perManager: Object.fromEntries(Object.entries(b.perManager).map(([id, l]) => [id, { dailyUsd: txt(l.dailyUsd), weeklyUsd: txt(l.weeklyUsd) }])),
});

/** Empty = no limit (null); a positive number = the limit; anything else = invalid (undefined). */
export function parseLimit(s: string): number | null | undefined {
  if (!s.trim()) return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** The PUT body for a limits draft, or an error naming the bad field. Managers with no limit are dropped. */
export function limitsPatch(d: LimitsDraft): { budget: { dailyUsd: number; weeklyUsd: number | null; perManager: Limits["perManager"] } } | { error: string } {
  const daily = parseLimit(d.dailyUsd);
  const weekly = parseLimit(d.weeklyUsd);
  if (daily === null || daily === undefined) return { error: "Daily limit must be a number above 0." };
  if (weekly === undefined) return { error: "Weekly limit must be a number above 0, or empty for none." };
  const perManager: Limits["perManager"] = {};
  for (const [id, l] of Object.entries(d.perManager)) {
    const [dd, ww] = [parseLimit(l.dailyUsd), parseLimit(l.weeklyUsd)];
    if (dd === undefined || ww === undefined) return { error: "Manager limits must be numbers above 0, or empty for none." };
    if (dd !== null || ww !== null) perManager[id] = { ...(dd === null ? {} : { dailyUsd: dd }), ...(ww === null ? {} : { weeklyUsd: ww }) };
  }
  return { budget: { dailyUsd: daily, weeklyUsd: weekly, perManager } };
}
