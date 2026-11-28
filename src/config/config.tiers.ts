import { TIER_ALIAS_MAP } from "../roles/model.ids.ts";

// The three model tiers and their defaults (split out of config.store.ts, which re-exports all of this).

export type Tier = "think" | "work" | "basic";
export const TIERS: Tier[] = ["think", "work", "basic"];

export const TIER_ALIAS: Record<Tier, "opus" | "sonnet" | "haiku"> = TIER_ALIAS_MAP;

export const TIER_ENV: Record<Tier, string> = {
  think: "ANTHROPIC_DEFAULT_OPUS_MODEL",
  work: "ANTHROPIC_DEFAULT_SONNET_MODEL",
  basic: "ANTHROPIC_DEFAULT_HAIKU_MODEL",
};

export const DEFAULT_TIER_MODELS: Record<Tier, string> = {
  think: "claude-opus-5-5",
  work: "claude-sonnet-5-5",
  basic: "claude-haiku-5-5",
};

export const isTier = (value: string): value is Tier => (TIERS as string[]).includes(value);
