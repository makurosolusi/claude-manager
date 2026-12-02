import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { MarketEntry } from "../src/market/market.types.ts";

// A fake agent-market built from the shared contract fixtures (test/fixtures/market, synced from agent-market):
// routes.json maps "GET <path>" to a file, so the fake is a lookup table and no test touches the network.

export const FIXTURES = join(import.meta.dir, "fixtures", "market");
export const MARKET_URL = "https://market.example.com";
export const read = (rel: string) => readFileSync(join(FIXTURES, rel));
export const readJsonFixture = (rel: string): any => JSON.parse(read(rel).toString("utf8")); // test-only: fixtures are plain JSON
const routes: Record<string, string> = readJsonFixture("routes.json");

export type Handler = Response | ((req: URL, init?: RequestInit) => Response | Promise<Response>);

export interface FakeMarket {
  fetchFn: typeof fetch;
  /** Every request seen, "GET /path?query", with its headers. */
  calls: { key: string; headers: Headers }[];
  /** Replace the response of a route (matched on path without the query); a function may throw to simulate an outage. */
  override: Record<string, Handler>;
}

export function fakeMarket(): FakeMarket {
  const m: FakeMarket = {
    calls: [],
    override: {},
    fetchFn: (async (input: URL | string, init?: RequestInit) => {
      const url = new URL(String(input));
      m.calls.push({ key: `GET ${url.pathname}${url.search}`, headers: new Headers(init?.headers) });
      const key = `GET ${url.pathname}`;
      const custom = m.override[key];
      if (custom) return typeof custom === "function" ? custom(url, init) : custom.clone();
      const file = routes[key];
      if (!file) return new Response(read("api/v1/errors/not-found.json"), { status: 404 });
      return new Response(read(file), { headers: { "content-type": file.endsWith(".json") ? "application/json" : "text/markdown" } });
    }) as typeof fetch,
  };
  return m;
}

/** The market as the owner would have pinned it on add: the fixture's first (root) key. */
export function pinned(over: Partial<MarketEntry> = {}): MarketEntry {
  const key = readJsonFixture("api/.well-known/agent-market.json").signingKeys[0];
  return { url: MARKET_URL, name: "Agent Market (fixture)", keyId: key.keyId, publicKey: key.publicKey, addedAt: "2026-07-01T00:00:00Z", ...over };
}

export const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), { ...init, headers: { "content-type": "application/json", ...init.headers } });
