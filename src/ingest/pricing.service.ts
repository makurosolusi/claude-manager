import { statSync } from "node:fs";
import { join } from "node:path";
import { appDir, claudeStateFile } from "../app.paths.ts";
import { readCatalog, type ModelCatalog } from "../models/models.catalog.ts";
import { readJson, sha256 } from "../storage/json.file.ts";

/** USD per million tokens (webSearchRequests: USD per request). Same shape as Claude Code's additionalModelCostsCache. */
export interface Rates {
  inputTokens: number;
  outputTokens: number;
  promptCacheWriteTokens: number;
  promptCacheWrite1hTokens: number;
  promptCacheReadTokens: number;
  webSearchRequests?: number;
  fast?: Partial<Rates>;
  longPrompt?: Partial<Rates> & { abovePromptTokens: number };
}
export type PricingTable = Record<string, Rates>;

export interface Usage {
  input: number;
  cache_5m: number;
  cache_1h: number;
  cache_read: number;
  output: number;
  web_search: number;
  speed: string | null;
  geo: string | null;
}

const WEB_SEARCH_USD = 0.01;
const US_GEO_MULTIPLIER = 1.1;
const rates = (input: number, output: number, w5m: number, w1h: number, read: number, extra: Partial<Rates> = {}): Rates => ({
  inputTokens: input,
  outputTokens: output,
  promptCacheWriteTokens: w5m,
  promptCacheWrite1hTokens: w1h,
  promptCacheReadTokens: read,
  webSearchRequests: WEB_SEARCH_USD,
  ...extra,
});
const fast2x = (r: Rates): Rates => ({
  ...r,
  fast: {
    inputTokens: r.inputTokens * 2,
    outputTokens: r.outputTokens * 2,
    promptCacheWriteTokens: r.promptCacheWriteTokens * 2,
    promptCacheWrite1hTokens: r.promptCacheWrite1hTokens * 2,
    promptCacheReadTokens: r.promptCacheReadTokens * 2,
  },
});

// Fallback when neither pricing.json nor Claude Code's cache knows a model. Source: RND/02 §7 (2026-11-27).
const opus45 = rates(5, 25, 6.25, 10, 0.5);
const sonnet45 = rates(3, 15, 3.75, 6, 0.3);
export const DEFAULT_PRICING: PricingTable = {
  "claude-fable-5-2": fast2x(rates(8, 40, 10, 16, 0.2)),
  "claude-opus-5-5": fast2x(rates(4, 20, 5, 8, 0.2)),
  "claude-opus-5": fast2x(opus45),
  "claude-opus-4-8": fast2x(opus45),
  "claude-opus-4-7": opus45,
  "claude-opus-4-6": opus45,
  "claude-opus-4-5": opus45,
  "claude-sonnet-5-5": rates(2, 10, 2.5, 4, 0.1),
  "claude-sonnet-5": rates(2, 10, 2.5, 4, 0.2),
  "claude-sonnet-4-6": sonnet45,
  "claude-sonnet-4-5": sonnet45,
  "claude-haiku-5-5": rates(0.1, 0.5, 0.125, 0.2, 0.01, {
    longPrompt: { abovePromptTokens: 100_000, inputTokens: 0.5, outputTokens: 2.5, promptCacheWriteTokens: 0.625, promptCacheWrite1hTokens: 1, promptCacheReadTokens: 0.05 },
  }),
  "claude-haiku-4-5": rates(1, 5, 1.25, 2, 0.1),
};

// Estimates for non-Claude models served through a connection (the gateway logs the provider's model name, see
// src/gateway). Matched by family, first match wins, after the exact table: an exact `pricing.json` entry overrides.
// Public list prices of a representative model per family (OpenAI, DeepSeek, Z.ai, Moonshot, 2026-12); providers
// charge no cache writes, so writes cost the input rate. These are estimates: a proxy may bill differently.
const flat = (input: number, output: number, read: number): Rates => rates(input, output, input, input, read);
export const PROVIDER_ESTIMATES: readonly (readonly [RegExp, Rates])[] = [
  [/^gpt-.*nano/, flat(0.05, 0.4, 0.005)],
  [/^gpt-.*mini/, flat(0.25, 2, 0.025)],
  [/^gpt-4o/, flat(2.5, 10, 1.25)],
  [/^gpt-4/, flat(2, 8, 0.5)],
  [/^gpt-/, flat(1.25, 10, 0.125)],
  [/^o\d+-mini/, flat(1.1, 4.4, 0.275)],
  [/^o\d+/, flat(2, 8, 0.5)],
  [/^deepseek/, flat(0.28, 0.42, 0.028)],
  [/^glm-.*(air|flash)/, flat(0.2, 1.1, 0.03)],
  [/^glm-/, flat(0.6, 2.2, 0.11)],
  [/^kimi/, flat(0.6, 2.5, 0.15)],
];

/** Family estimate for a provider model id (lowercased, `vendor/` prefix and date suffix dropped); undefined for Claude and unknown ids. */
export function estimateRates(model: string): Rates | undefined {
  const id = model.trim().toLowerCase().replace(/^.*\//, "").replace(/-\d{4}-?\d{2}-?\d{2}$/, "");
  return PROVIDER_ESTIMATES.find(([re]) => re.test(id))?.[1];
}

export interface Pricing {
  table: PricingTable;
  /** Changes whenever any rate changes; stored per request so stale costs get recomputed. */
  version: string;
}

export const pricingPath = () => join(appDir(), "pricing.json");

/** Object keys sorted at every level, so the version hash ignores key order (Claude Code may rewrite its cache reordered). */
const sortedKeys = (_k: string, v: unknown) =>
  v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v;

/** Stable 12-hex version of a pricing table: equal rates give an equal version whatever the key order. */
export const pricingVersion = (table: PricingTable) => sha256(JSON.stringify(table, sortedKeys)).slice(0, 12);

// The sync tick calls loadPricing every 5 s and ~/.claude.json can be large: a source is re-read only when its
// mtime or size moved. Keyed by path, so a test's temp HOME never sees another's cache.
const sources = new Map<string, { stamp: string; value: unknown }>();

async function readCached<T>(path: string, read: (p: string) => Promise<T | undefined>): Promise<T | undefined> {
  const st = statSync(path, { throwIfNoEntry: false });
  const stamp = st ? `${st.mtimeMs}:${st.size}` : "absent";
  const hit = sources.get(path);
  if (hit?.stamp === stamp) return hit.value as T | undefined;
  const value = st ? await read(path) : undefined;
  sources.set(path, { stamp, value });
  return value;
}

// List prices give only input and output; Anthropic's cache rates are fixed multiples of the input rate.
const CACHE_WRITE_5M_X = 1.25;
const CACHE_WRITE_1H_X = 2;
const CACHE_READ_X = 0.1;

/**
 * Rates from the live model catalog's list prices (Claude families only), cache rates derived from the input rate.
 * A built-in entry keeps its fast and long-prompt extras, which no list gives.
 */
export function catalogRates(cat: ModelCatalog | null): PricingTable {
  const out: PricingTable = {};
  for (const m of cat?.models ?? []) {
    if (!m.price || m.family === "other") continue;
    const { in: input, out: output } = m.price;
    out[m.id] = { ...DEFAULT_PRICING[m.id], ...rates(input, output, input * CACHE_WRITE_5M_X, input * CACHE_WRITE_1H_X, input * CACHE_READ_X) };
  }
  return out;
}

/** Resolution order (last wins per model): built-in defaults → live catalog list prices → Claude Code's local cache → ~/.claude-manager/pricing.json. */
export async function loadPricing(): Promise<Pricing> {
  // Claude Code rewrites this file constantly; a torn/invalid read just means "use the other sources".
  const state = await readCached(claudeStateFile(), (p) => readJson<{ additionalModelCostsCache?: PricingTable }>(p).catch(() => undefined));
  const table = {
    ...DEFAULT_PRICING,
    ...catalogRates(readCatalog()),
    ...state?.additionalModelCostsCache,
    ...(await readCached(pricingPath(), (p) => readJson<PricingTable>(p))),
  };
  // The estimates are part of the version, so a change to them re-prices stored rows too.
  const estimates: PricingTable = Object.fromEntries(PROVIDER_ESTIMATES.map(([re, r]) => [re.source, r]));
  return { table, version: sha256(pricingVersion(table) + pricingVersion(estimates)).slice(0, 12) };
}

/**
 * Exact id, else without the date / [1m] suffix, else a provider family estimate (`estimateRates`). No fuzzy match on
 * Claude ids: an unknown Claude model is reported, not mispriced.
 */
export const ratesFor = (table: PricingTable, model: string): Rates | undefined =>
  table[model] ?? table[model.replace(/\[.*$/, "").replace(/-\d{8}$/, "")] ?? estimateRates(model);

/** USD for one API request; undefined when the model has no known rates. */
export function requestCost(u: Usage, base: Rates | undefined): number | undefined {
  if (!base) return undefined;
  let r: Rates = base;
  const promptTokens = u.input + u.cache_5m + u.cache_1h + u.cache_read;
  if (base.longPrompt && promptTokens > base.longPrompt.abovePromptTokens) r = { ...r, ...base.longPrompt };
  if (u.speed === "fast" && base.fast) r = { ...r, ...base.fast };
  const cost =
    (u.input * r.inputTokens +
      u.cache_5m * r.promptCacheWriteTokens +
      u.cache_1h * r.promptCacheWrite1hTokens +
      u.cache_read * r.promptCacheReadTokens +
      u.output * r.outputTokens) /
      1e6 +
    u.web_search * (r.webSearchRequests ?? WEB_SEARCH_USD);
  // ponytail: applies the US-only uplift to every model; officially it is 4.6+ only (pre-4.6 + geo=us is rare).
  return u.geo === "us" ? cost * US_GEO_MULTIPLIER : cost;
}
