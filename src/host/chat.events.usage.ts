/**
 * Per-turn model cost and account rate-limit mapping for `chat.events.ts` (real claude 2.1.332 shapes, PLAN/13 §2.2).
 * `total_cost_usd` is cumulative per process, so the per-turn split comes from `model_usage_since_last_result`.
 */
type Json = Record<string, any>;

/** One model's share of a turn: what it cost and how many tokens it used. Token fields are absent when not reported. */
export interface TurnModel {
  model: string;
  costUsd: number;
  inputTokens?: number;
  outputTokens?: number;
}

/** An account rate-limit window reading. Never carries account or overage details. */
export interface RateLimitEvent {
  type: "rate_limit";
  /** `rateLimitType`: "five_hour" | "seven_day" | another window name. */
  window: string;
  /** Used share of the window, 0-100, when the line reports a utilization. */
  usedPct?: number;
  /** ISO time the window resets. */
  resetsAt?: string;
  /** The reading says the limit was reached (status "rejected"), not only how much is used. */
  rejected?: true;
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Per-model usage of the turn, or undefined when the result has no `model_usage_since_last_result`. */
export function turnModelsOf(result: Json): TurnModel[] | undefined {
  const usage = result.model_usage_since_last_result;
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return undefined;
  const models = Object.entries(usage as Json).map(([model, u]): TurnModel => ({
    model,
    costUsd: finite(u?.costUSD) ? u.costUSD : 0,
    ...(finite(u?.inputTokens) ? { inputTokens: u.inputTokens } : {}),
    ...(finite(u?.outputTokens) ? { outputTokens: u.outputTokens } : {}),
  }));
  return models.length ? models : undefined;
}

/** `resetsAt` is epoch seconds on the wire; an unusable value yields undefined. */
const isoOf = (secs: unknown): string | undefined => {
  if (!finite(secs)) return undefined;
  const d = new Date(secs * 1000);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
};

/** Maps a `rate_limit_event` line to a `rate_limit` UI event; null when it names no window. */
export function mapRateLimit(m: Json): RateLimitEvent | null {
  const info = m.rate_limit_info;
  const window = info?.rateLimitType;
  if (typeof window !== "string" || !window) return null;
  const w = info.unifiedWindows?.[window];
  const util = w?.utilization;
  const resetsAt = isoOf(w?.resetsAt ?? info.resetsAt);
  return {
    type: "rate_limit",
    window,
    ...(finite(util) ? { usedPct: Math.round(util * 1000) / 10 } : {}), // utilization is a 0-1 fraction (0.63 = 63%)
    ...(resetsAt ? { resetsAt } : {}),
    ...(info.status === "rejected" ? { rejected: true as const } : {}),
  };
}
