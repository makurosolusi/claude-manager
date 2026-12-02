import { loadConfig } from "../config/config.store.ts";
import { checkInstalled } from "../market/market.client.ts";
import { marketInstalls, refsOf } from "../market/market.installed.ts";
import { applyMarketStatus } from "../market/market.revoke.ts";
import type { MarketDeps, MarketEntry } from "../market/market.types.ts";

// Refreshes every added market's catalogue and checks the agents hired from it: a revoked one is disabled, a newer
// version is announced (PLAN/plan.market-client.md §5). Runs every 6 h in the host and on demand from the dashboard and CLI.

export const MARKET_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface MarketTickDeps {
  log: (line: string) => void;
  /** Tells the owner (the notify command) about a revocation or an update. */
  notify?: (text: string) => void;
  market?: MarketDeps;
  /** Only this market (url or name already resolved by the caller). */
  only?: MarketEntry;
}

export interface MarketRefresh {
  url: string;
  name: string;
  ok: boolean;
  /** The market was unreachable and the cache was used. */
  stale: boolean;
  error?: string;
  updates: { id: string; installed: string; latest: string }[];
  revoked: { id: string; version: string; reason: string; at: string }[];
  /** Local names disabled by this pass. */
  disabled: string[];
}

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
let busy = false;

/** One pass over the markets. Never throws: a failing market is logged with its host and reported as `ok: false`. A pass still running makes this one a no-op. */
export async function marketRefreshTick(d: MarketTickDeps): Promise<MarketRefresh[]> {
  if (busy) return [];
  busy = true;
  try {
    const config = await loadConfig();
    const markets = d.only ? [d.only] : (config.markets ?? []);
    const out: MarketRefresh[] = [];
    for (const market of markets) {
      const host = new URL(market.url).host;
      const row: MarketRefresh = { url: market.url, name: market.name, ok: false, stale: false, updates: [], revoked: [], disabled: [] };
      try {
        const installs = marketInstalls(config, [market]).filter((i) => i.market?.url === market.url);
        const status = await checkInstalled(market, refsOf(installs), d.market);
        const outcome = await applyMarketStatus(host, installs, status);
        outcome.notices.forEach((n) => d.notify?.(n));
        Object.assign(row, { ok: true, stale: status.stale, updates: status.updates, revoked: status.revoked, disabled: outcome.disabled });
      } catch (err) {
        row.error = msg(err);
        d.log(`market ${host}: refresh failed: ${row.error}`);
      }
      out.push(row);
    }
    return out;
  } catch (err) {
    d.log(`market refresh failed: ${msg(err)}`);
    return [];
  } finally {
    busy = false;
  }
}
