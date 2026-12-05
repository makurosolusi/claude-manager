import { CliError } from "../cli.error.ts";
import { configEtag } from "../config/config.apply.ts";
import { configPath, loadConfig } from "../config/config.store.ts";
import { readText } from "../install/install.target.ts";
import { LIST_LIMIT_DEFAULT, LIST_LIMIT_MAX } from "../market/contract/contract.types.ts";
import { parseAgentDetail, parseAgentList } from "../market/contract/contract.validate.ts";
import { installId, readCatalogue } from "../market/market.cache.ts";
import { findMarket, listMarkets } from "../market/market.config.ts";
import { marketGetJson } from "../market/market.fetch.ts";
import { isEdited, marketInstalls, type MarketInstall } from "../market/market.installed.ts";
import { marketTokenOf } from "./market.published.api.ts";
import { fingerprint, revocationFor } from "../market/market.verify.ts";
import { MarketError, type MarketDeps, type MarketEntry } from "../market/market.types.ts";
import type {
  AgentCard, CatalogueResponse, DetailResponse, DownloadStats, InstalledMark, InstalledResponse, MarketsResponse, ReviewView,
} from "./market.types.ts";

// GET /api/market/*: reads. The catalogue pages are proxied from the market and cached in memory for a few minutes; when the
// market does not answer, the last copy is served with `stale: true`. Nothing from the market is passed through unchecked.

export const PROXY_TTL_MS = 5 * 60 * 1000;
const PROXY_MAX_ENTRIES = 200;
const SORTS = ["downloads", "updated", "rating"];
const REVIEWS_LIMIT = 10;
const REVIEW_BODY_MAX = 2000;
const TEXT_MAX = 200;
const asText = (v: unknown, max = TEXT_MAX): string => (typeof v === "string" ? v.slice(0, max) : "");
const asNum = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** The market a request names (`?market=` url or name); the only market when there is just one. */
export function pickMarket(markets: MarketEntry[], wanted: string | null): MarketEntry {
  if (!markets.length) throw new CliError("no market added yet", 1, "not_found");
  if (wanted === null) {
    if (markets.length > 1) throw new CliError("market: required, several markets are added");
    return markets[0]!;
  }
  const hit = findMarket(markets, wanted);
  if (!hit) throw new CliError(`no market named ${wanted.slice(0, 80)}; known: ${markets.map((m) => m.name).join(", ")}`, 1, "not_found");
  return hit;
}

const mark = (installs: MarketInstall[], market: MarketEntry, id: string, latest: string | undefined): InstalledMark | null => {
  const hit = installs.find((i) => i.market?.url === market.url && i.id === id);
  return hit ? { name: hit.name, version: hit.version, update: !!latest && latest !== hit.version } : null;
};

function reviewOf(raw: unknown): ReviewView | null {
  const r = raw as { id?: unknown; author?: { handle?: unknown }; rating?: unknown; body?: unknown; version?: unknown; createdAt?: unknown } | null;
  if (!r || typeof r !== "object") return null;
  return { id: asText(r.id, 40), handle: asText(r.author?.handle, 40), rating: asNum(r.rating), body: asText(r.body, REVIEW_BODY_MAX), version: typeof r.version === "string" ? asText(r.version, 40) : null, createdAt: asText(r.createdAt, 40) };
}

export function makeMarketReads(deps: MarketDeps = {}) {
  const cache = new Map<string, { at: number; value: unknown }>();
  const now = () => (deps.now?.() ?? new Date()).getTime();

  /** `parse(json)` of `path`, served from memory while fresh and, when the market fails, from memory however old. */
  async function proxied<T>(market: MarketEntry, path: string, kind: "list", parse: (json: unknown) => T): Promise<{ value: T; stale: boolean }> {
    const key = `${market.url}${path}`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < PROXY_TTL_MS) return { value: hit.value as T, stale: false };
    try {
      const { json } = await marketGetJson(market.url, path, kind, { headers: { "X-Install-Id": await installId(), accept: "application/json" }, deps });
      let value: T;
      try {
        value = parse(json);
      } catch (err) {
        throw new MarketError("bad-response", `${new URL(market.url).host}${path}: ${(err as Error).message}`, { cause: err });
      }
      if (cache.size >= PROXY_MAX_ENTRIES) cache.delete(cache.keys().next().value!);
      cache.set(key, { at: now(), value });
      return { value, stale: false };
    } catch (err) {
      if (hit) return { value: hit.value as T, stale: true };
      throw err;
    }
  }

  const etag = async () => configEtag(await readText(configPath()));

  return {
    async markets(): Promise<MarketsResponse> {
      const markets = await listMarkets();
      return {
        markets: await Promise.all(markets.map(async (m) => {
          const c = await readCatalogue(m.url);
          return { name: m.name, url: m.url, host: new URL(m.url).host, keyId: m.keyId, fingerprint: fingerprint(m.publicKey), addedAt: m.addedAt, fetchedAt: c?.fetchedAt ?? null, agents: Object.keys(c?.agents ?? {}).length, token: marketTokenOf(m.url) };
        })),
        etag: await etag(),
      };
    },

    /** Agents hired from a market, judged by the cached catalogue only (no network). */
    async installed(): Promise<InstalledResponse> {
      const config = await loadConfig();
      const items = await Promise.all(marketInstalls(config, config.markets ?? []).map(async (i) => {
        const c = i.market ? await readCatalogue(i.market.url) : undefined;
        const latest = c?.agents[i.id]?.latestVersion ?? null;
        const hit = c ? revocationFor(c.revoked, i.id, i.version) : undefined;
        return {
          name: i.name, id: i.id, market: i.market ? { name: i.market.name, url: i.market.url } : null, version: i.version, latest,
          update: !!latest && latest !== i.version, revoked: hit ? { reason: hit.reason, at: hit.at } : null,
          edited: await isEdited(config, i.name), disabled: config.disabledRoles.includes(i.name),
        };
      }));
      return { items, etag: await etag() };
    },

    /** One catalogue page: `q`, `category`, `tag`, `sort`, `cursor` and `limit` pass to the market (checked first), cards get an installed mark. */
    async agents(url: URL): Promise<CatalogueResponse> {
      const config = await loadConfig();
      const market = pickMarket(config.markets ?? [], url.searchParams.get("market"));
      const q = new URLSearchParams({ type: "worker" });
      for (const k of ["q", "category", "tag", "cursor"]) {
        const v = url.searchParams.get(k);
        if (v) q.set(k, v.slice(0, TEXT_MAX));
      }
      const sort = url.searchParams.get("sort");
      if (sort) {
        if (!SORTS.includes(sort)) throw new CliError(`sort: expected one of ${SORTS.join(", ")}`);
        q.set("sort", sort);
      }
      const limit = Number(url.searchParams.get("limit") ?? LIST_LIMIT_DEFAULT);
      if (!Number.isInteger(limit) || limit < 1 || limit > LIST_LIMIT_MAX) throw new CliError(`limit: expected 1 to ${LIST_LIMIT_MAX}`);
      q.set("limit", String(limit));
      const { value, stale } = await proxied(market, `/v1/agents?${q}`, "list", parseAgentList);
      const installs = marketInstalls(config, [market]);
      const items: AgentCard[] = value.items.map((a) => ({ ...a, installed: mark(installs, market, a.id, a.latestVersion) }));
      return { market: { name: market.name, url: market.url }, items, nextCursor: value.nextCursor, stale };
    },

    /** One agent with its versions, the first reviews and download counts (the last two are best effort and say why when missing). */
    async detail(url: URL, id: string): Promise<DetailResponse> {
      const config = await loadConfig();
      const market = pickMarket(config.markets ?? [], url.searchParams.get("market"));
      const { value: agent, stale } = await proxied(market, `/v1/agents/${id}`, "list", parseAgentDetail);
      const warnings: string[] = [];
      const extra = async <T>(what: string, path: string, parse: (j: unknown) => T): Promise<T | null> => {
        try {
          return (await proxied(market, path, "list", parse)).value;
        } catch (err) {
          warnings.push(`${what}: ${(err as Error).message}`);
          return null;
        }
      };
      const reviews = await extra("reviews", `/v1/agents/${id}/reviews?limit=${REVIEWS_LIMIT}`, (j) => {
        const o = j as { items?: unknown[]; nextCursor?: unknown };
        if (!Array.isArray(o?.items)) throw new Error("items missing");
        return { items: o.items.slice(0, REVIEWS_LIMIT).map(reviewOf).filter((r): r is ReviewView => r !== null), nextCursor: typeof o.nextCursor === "string" ? o.nextCursor : null };
      });
      const downloads = await extra("downloads", `/v1/agents/${id}/downloads`, (j): DownloadStats => {
        const o = j as { total?: unknown; daily?: unknown[] };
        if (!Array.isArray(o?.daily)) throw new Error("daily missing");
        return { total: asNum(o.total), daily: o.daily.map((d) => ({ day: asText((d as { day?: unknown })?.day, 10), installs: asNum((d as { installs?: unknown })?.installs) })) };
      });
      const c = await readCatalogue(market.url);
      const revoked = (c?.revoked ?? []).filter((r) => r.id === id).map(({ version, reason, at }) => ({ version, reason, at }));
      return { market: { name: market.name, url: market.url }, agent, installed: mark(marketInstalls(config, [market]), market, id, agent.latestVersion), revoked, reviews, downloads, warnings, stale };
    },
  };
}
