import { CliError } from "../cli.error.ts";
import { withConfigLock } from "../config/config.apply.ts";
import { loadConfig, saveConfig } from "../config/config.store.ts";
import { removeMarketToken } from "./market.credentials.ts";
import { normalizeMarketUrl } from "./market.fetch.ts";
import type { MarketEntry } from "./market.types.ts";

/** The markets in config.json, in the order they were added. */
export async function listMarkets(): Promise<MarketEntry[]> {
  return (await loadConfig()).markets ?? [];
}

/** Finds a market by URL (normalised) or by name (case-insensitive); undefined when none matches. */
export function findMarket(markets: MarketEntry[], urlOrName: string): MarketEntry | undefined {
  // A name such as "acme:eu" parses as a URL with a foreign scheme; an unusable URL is just not a URL match.
  const url = /^https?:\/\//i.test(urlOrName) && URL.canParse(urlOrName) ? normalizeMarketUrl(urlOrName) : undefined;
  return markets.find((m) => m.url === url || m.name.toLowerCase() === urlOrName.toLowerCase());
}

/** Saves a market the owner confirmed (its key is pinned from now on). A URL or name already added is a conflict. */
export async function addMarketEntry(entry: MarketEntry): Promise<void> {
  const clean = { ...entry, url: normalizeMarketUrl(entry.url) };
  await withConfigLock(async () => {
    const config = await loadConfig();
    const markets = config.markets ?? [];
    if (markets.some((m) => m.url === clean.url || m.name.toLowerCase() === clean.name.toLowerCase()))
      throw new CliError(`market "${clean.name}" (${clean.url}) is already added`, 1, "conflict");
    await saveConfig({ ...config, markets: [...markets, clean] });
  });
}

/** Removes a market by URL or name and returns it, with its publish token; its cache stays on disk (cheap, and re-adding finds it). */
export function removeMarketEntry(urlOrName: string): Promise<MarketEntry> {
  return withConfigLock(async () => {
    const { markets = [], ...rest } = await loadConfig();
    const hit = findMarket(markets, urlOrName);
    if (!hit) throw new CliError(`no market "${urlOrName}"`, 1, "not_found");
    const left = markets.filter((m) => m !== hit);
    await saveConfig({ ...rest, ...(left.length ? { markets: left } : {}) });
    removeMarketToken(hit.url);
    return hit;
  });
}
