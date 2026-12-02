import { LIST_LIMIT_MAX } from "../market/contract/contract.types.ts";
import { parseAgentList } from "../market/contract/contract.validate.ts";
import { installId } from "../market/market.cache.ts";
import { inspectMarket, type MarketCandidate } from "../market/market.client.ts";
import { findMarket, listMarkets } from "../market/market.config.ts";
import { asCliError } from "../market/market.error.ts";
import { marketGetJson } from "../market/market.fetch.ts";
import type { MarketDeps } from "../market/market.types.ts";
import type { LocalMarketResponse, MarketCandidateView } from "./market.types.ts";

/** Where a self-hosted agent-market listens by default (its dev server); offered on first run. */
export const LOCAL_MARKET_URL = "http://localhost:3000";

/** Agents on the first list page; null when the list does not answer, so a preview never fails on it. */
async function countAgents(url: string, deps: MarketDeps): Promise<{ agents: number | null; agentsMore: boolean }> {
  try {
    const { json } = await marketGetJson(url, `/v1/agents?type=worker&limit=${LIST_LIMIT_MAX}`, "list", { headers: { "X-Install-Id": await installId(), accept: "application/json" }, deps });
    const page = parseAgentList(json);
    return { agents: page.items.length, agentsMore: page.nextCursor !== null };
  } catch (err) {
    console.warn(`market preview: agent count of ${new URL(url).host} unavailable: ${(err as Error).message}`);
    return { agents: null, agentsMore: false };
  }
}

/** The market at `url` as the owner is asked to trust it; `count` adds the agent count (previews only). */
export async function candidateOf(url: string, deps: MarketDeps, count: boolean): Promise<{ inspected: MarketCandidate; view: MarketCandidateView }> {
  const c = await inspectMarket(url, deps).catch((err) => { throw asCliError(err); });
  const counted = count ? await countAgents(c.entry.url, deps) : { agents: null, agentsMore: false };
  return { inspected: c, view: { name: c.entry.name, url: c.entry.url, keyId: c.entry.keyId, fingerprint: c.fingerprint, minClientVersion: c.wellKnown.minClientVersion, ...counted } };
}

/** An agent-market on this machine, if one answers at LOCAL_MARKET_URL; any failure just means "none". */
export async function localMarket(deps: MarketDeps): Promise<LocalMarketResponse> {
  const added = findMarket(await listMarkets(), LOCAL_MARKET_URL) !== undefined;
  try {
    return { url: LOCAL_MARKET_URL, candidate: (await candidateOf(LOCAL_MARKET_URL, deps, true)).view, added };
  } catch {
    // Nothing listening is the normal case on first run, not an error; Add market with this URL shows the real cause.
    return { url: LOCAL_MARKET_URL, candidate: null, added };
  }
}
