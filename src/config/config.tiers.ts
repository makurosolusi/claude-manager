import { LATEST_MODEL, TIER_ALIAS_MAP } from "../roles/model.ids.ts";

// The three model tiers and their defaults (split out of config.store.ts, which re-exports all of this).

export type Tier = "think" | "work" | "basic";
export const TIERS: Tier[] = ["think", "work", "basic"];

export const TIER_ALIAS: Record<Tier, "opus" | "sonnet" | "haiku"> = TIER_ALIAS_MAP;

export const TIER_ENV: Record<Tier, string> = {
  think: "ANTHROPIC_DEFAULT_OPUS_MODEL",
  work: "ANTHROPIC_DEFAULT_SONNET_MODEL",
  basic: "ANTHROPIC_DEFAULT_HAIKU_MODEL",
};

/** Fallback only: a tier the owner never set follows the newest model of its family (latestTierIds, src/models/models.catalog.ts). */
export const DEFAULT_TIER_MODELS: Record<Tier, string> = {
  think: "claude-opus-5-5",
  work: "claude-sonnet-5-5",
  basic: "claude-haiku-5-5",
};

/** Every id the app ever shipped as a tier default: stored, it reads as auto, not as a pick (T-927 manager decision Q1).
 *  When DEFAULT_TIER_MODELS changes, add the old id here. */
export const PAST_DEFAULT_TIER_MODELS: Record<Tier, readonly string[]> = {
  think: ["claude-opus-5-5"],
  work: ["claude-sonnet-5-5"],
  basic: ["claude-haiku-5-5"],
};

/** True when a stored tier value means "follow the newest": the `latest` sentinel or a past built-in default. */
export const isAutoTierValue = (tier: Tier, model: string): boolean =>
  model.trim() === LATEST_MODEL || PAST_DEFAULT_TIER_MODELS[tier].includes(model.trim());

export const isTier = (value: string): value is Tier => (TIERS as string[]).includes(value);
