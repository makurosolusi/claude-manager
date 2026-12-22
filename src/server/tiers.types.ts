import type { Tier } from "../config/config.store.ts";

// Filled by buildTiers (src/tiers/tiers.catalog.ts) from the live model catalog (docs/plans/model-tiers-live-t927.md).
export interface TierModelOption {
  id: string; input_usd: number | null; output_usd: number | null; in_pricing: boolean; requests_30d: number;
  /** Human name from a live list ("Claude Opus 5.6"); null when no list named it. */
  display_name: string | null;
  /** ISO release time from a live list; null when unknown. */
  created_at: string | null;
  /** First seen by the model catalog in the last 14 days. */
  is_new: boolean;
  /** "active", "deprecated", "retired" or another provider word. */
  lifecycle: string;
  /** Catalog sources that list it: "anthropic", "openai", "openrouter", "claude-code"; empty when no list names it. */
  sources: string[];
}
export interface TierSummary {
  tier: Tier; alias: "opus" | "sonnet" | "haiku"; env: string; model: string;
  requests_30d: number; cost_30d: number; unpriced_30d: number; // requests served by `model` (normalized match)
  /** Same 30-day tokens re-priced per option id (incl. the current model as baseline); null = no rates. */
  estimate_30d: Record<string, number | null>;
  /** The owner never pinned this tier: it follows the newest model of its family. */
  follows_latest: boolean;
  /** Newest confirmed model of this tier's family; null when unknown. */
  latest: string | null;
}
/** Catalog health: live = a list answered recently; stale = only an older list; fallback = the built-in table. */
export interface TiersCatalogStatus { state: "live" | "stale" | "fallback"; checked_at: string | null; sources: { name: string; ok: boolean }[] }
export interface TiersResponse { tiers: TierSummary[]; models: TierModelOption[]; etag: string; days: number; catalog: TiersCatalogStatus }
export interface TierWriteResult { tier: Tier; model: string; previous: string; applied: number; etag: string }
