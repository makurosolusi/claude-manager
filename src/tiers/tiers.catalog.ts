import type { Database } from "bun:sqlite";
import { configEtag } from "../config/config.apply.ts";
import { configPath, parseConfig, TIER_ALIAS, TIER_ENV, TIERS, type Config } from "../config/config.store.ts";
import { modelCounts, tierBuckets, type TierBucket } from "../db/tiers.repository.ts";
import { ratesFor, type Pricing } from "../ingest/pricing.service.ts";
import { catalogStatus, isNewModel, latestTierIds, readCatalog, type LatestIds, type ModelCatalog } from "../models/models.catalog.ts";
import type { TierModelOption, TierSummary, TiersResponse } from "../server/tiers.types.ts";
import { MODEL_ID_RE } from "../roles/model.ids.ts";
import { readText } from "../install/install.target.ts";
import { reprice } from "./tier.estimate.ts";

/** Window of usage shown and re-priced. */
export const TIER_DAYS = 30;
const MS_PER_DAY = 86_400_000;
/** Threshold for rates without a long-prompt tier: no request is ever "long". */
const NEVER_LONG = Number.MAX_SAFE_INTEGER;

/** Mirrors `ratesFor`/SQL normalization: trim, lowercase, drop `[1m]`, then a trailing `-YYYYMMDD`. */
export const normalizeModelId = (id: string): string => id.trim().toLowerCase().replace(/\[1m\]$/, "").replace(/-\d{8}$/, "");

const thresholdOf = (id: string, pricing: Pricing) => ratesFor(pricing.table, id)?.longPrompt?.abovePromptTokens ?? NEVER_LONG;

/** The tier models and etag of ONE read of config.json, so the etag always describes the models shown. */
export interface TiersConfig { tiers: Config["tiers"]; tiersAuto?: Config["tiersAuto"]; etag: string }

/** The live model catalog and the newest id per family that buildTiers shows next to the tiers. */
export interface TiersLive { catalog: ModelCatalog | null; latest: LatestIds }

/**
 * Reads config.json once and derives both the tier models and the etag from that same text (a separate
 * loadConfig + file read could straddle a write). A broken file is a server error (see parseConfig).
 */
export async function loadTiersConfig(): Promise<TiersConfig> {
  const path = configPath();
  const text = await readText(path);
  const { tiers, tiersAuto } = parseConfig(text ?? "{}", path);
  return { tiers, ...(tiersAuto ? { tiersAuto } : {}), etag: configEtag(text) };
}

/** Lifecycle that keeps a catalog model out of the options unless a tier still uses it. */
const RETIRED = "retired";

/** Tier model editor data: per-tier 30-day usage served by the configured model, plus what the same tokens would cost on each known model. */
export function buildTiers(
  config: TiersConfig, db: Database, pricing: Pricing, now: Date,
  live: TiersLive = { catalog: readCatalog(), latest: latestTierIds(now.getTime()) },
): TiersResponse {
  const since = new Date(now.getTime() - TIER_DAYS * MS_PER_DAY).toISOString();
  const counts = new Map(modelCounts(db, since).map((c) => [c.model, c.requests]));
  const tierModel = Object.fromEntries(TIERS.map((t) => [t, normalizeModelId(config.tiers[t])]));
  const current = new Set(Object.values(tierModel));
  const catalog = new Map((live.catalog?.models ?? []).map((m) => [normalizeModelId(m.id), m]));

  const ids = new Set<string>();
  // Catalog ids outside the Claude families (an OpenAI-type connection's list) are not tier options.
  const fromCatalog = [...catalog].filter(([, m]) => m.family !== "other").map(([id]) => id);
  for (const raw of [...fromCatalog, ...Object.keys(pricing.table), ...counts.keys(), ...Object.values(config.tiers)]) {
    const id = normalizeModelId(raw);
    if (!MODEL_ID_RE.test(id)) continue;
    if (catalog.get(id)?.lifecycle.toLowerCase() === RETIRED && !current.has(id)) continue;
    ids.add(id);
  }
  const nowMs = now.getTime();
  const models: TierModelOption[] = [...ids].sort().map((id) => {
    const rates = ratesFor(pricing.table, id);
    const m = catalog.get(id);
    return {
      id,
      input_usd: rates?.inputTokens ?? null,
      output_usd: rates?.outputTokens ?? null,
      in_pricing: !!rates,
      requests_30d: counts.get(id) ?? 0,
      display_name: m?.display_name ?? null,
      created_at: m?.created_at ?? null,
      is_new: m ? isNewModel(m, nowMs) : false,
      lifecycle: m?.lifecycle ?? "active",
      sources: m ? [...m.sources] : [],
    };
  });

  // One bucket query per distinct long-prompt threshold (usually 1-2), each covering all three tiers: no N+1.
  const served = [...new Set(Object.values(tierModel))];
  const byThreshold = new Map<number, TierBucket[]>();
  for (const id of ids) {
    const t = thresholdOf(id, pricing);
    if (!byThreshold.has(t)) byThreshold.set(t, tierBuckets(db, since, served, t));
  }
  const bucketsFor = (model: string, threshold: number) => (byThreshold.get(threshold) ?? []).filter((b) => b.model === model);

  // ponytail: only requests served by the current tier model are re-priced; traffic that other models handled
  // (reroutes, earlier settings) is ignored. Upgrade: price all family traffic if the estimate must cover history.
  const tiers: TierSummary[] = TIERS.map((tier) => {
    const model = tierModel[tier]!;
    const own = bucketsFor(model, thresholdOf(model, pricing));
    const estimate_30d: Record<string, number | null> = {};
    for (const id of ids) estimate_30d[id] = reprice(bucketsFor(model, thresholdOf(id, pricing)), ratesFor(pricing.table, id));
    return {
      tier,
      alias: TIER_ALIAS[tier],
      env: TIER_ENV[tier],
      model: config.tiers[tier],
      requests_30d: own.reduce((n, b) => n + b.requests, 0),
      cost_30d: own.reduce((n, b) => n + b.cost_usd, 0),
      unpriced_30d: own.reduce((n, b) => n + b.unpriced, 0),
      estimate_30d,
      follows_latest: config.tiersAuto?.[tier] !== undefined,
      latest: live.latest[TIER_ALIAS[tier]] ?? null,
    };
  });

  return { tiers, models, etag: config.etag, days: TIER_DAYS, catalog: catalogStatus(live.catalog, nowMs) };
}
