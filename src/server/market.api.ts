import { CliError, REASON_STATUS } from "../cli.error.ts";
import { MarketError, type MarketDeps } from "../market/market.types.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { localMarket } from "./market.candidate.api.ts";
import { marketIcon } from "./market.icon.api.ts";
import { hireDivision, makePackReads, removeDivision } from "./market.packs.api.ts";
import { makeMarketReads } from "./market.read.api.ts";
import { addMarket, fire, hire, refresh, removeMarket, update, type Body, type WriteCtx } from "./market.write.api.ts";
import { errorResponse, fail, trim } from "./policy.api.ts";
import { checkWrite } from "./write.guard.ts";

// The agent market, for the Market page and (through the same code) the `market` command.
//   GET    /api/market/markets                      added markets (+ config etag)
//   GET    /api/market/installed                    agents hired from a market: version, update, revoked, edited (cached, no network)
//   GET    /api/market/agents?market&q&category&tag&sort&cursor&limit   catalogue page (proxied, cached 5 min, `stale` when offline)
//   GET    /api/market/local                        an agent-market on this machine (LOCAL_MARKET_URL), offered on first run
//   GET    /api/market/icon/:sha?market             a PNG icon from that market, verified and cached on disk
//   GET    /api/market/agents/:author/:slug?market  detail + versions + reviews + download counts
//   POST   /api/market/markets   {url, dryRun?} | {url, fingerprint}   inspect, then add after the owner confirmed the key
//   DELETE /api/market/markets/:name                remove a market (hired agents stay)
//   POST   /api/market/hire      {market?, id, version?, name?, dryRun?}   If-Match unless dryRun
//   POST   /api/market/update    {name, version?, action?: keep|take, acceptNewTools?, dryRun?}
//   POST   /api/market/fire      {name, force?}
//   GET    /api/market/packs[/:author/:slug]        division packs (proxied; 404 from an old market = "no divisions yet")
//   POST   /api/market/hire-division   {market?, id, version?, divisionId?, dryRun?}   If-Match unless dryRun
//   POST   /api/market/remove-division {divisionId, fireHired?}   If-Match
//   POST   /api/market/refresh   {market?}          refresh catalogues, disable revoked agents, announce updates

const MARKETS = "/api/market/markets";
const INSTALLED = "/api/market/installed";
const LOCAL = "/api/market/local";
const AGENTS = "/api/market/agents";
const HIRE = "/api/market/hire";
const UPDATE = "/api/market/update";
const FIRE = "/api/market/fire";
const REFRESH = "/api/market/refresh";
const PACKS = "/api/market/packs";
const PACK_ITEM = /^\/api\/market\/packs\/([^/]+\/[^/]+)$/;
const MARKET_ITEM = /^\/api\/market\/markets\/([^/]+)$/;
const ICON_ITEM = /^\/api\/market\/icon\/([^/]+)$/;
const AGENT_ITEM = /^\/api\/market\/agents\/([^/]+\/[^/]+)$/;
const BAD_GATEWAY = 502;
/** Market failures that are the market's own (down, too big, nonsense), as opposed to a refusal after verification. */
const UPSTREAM_CODES = new Set(["network", "status", "too-large", "redirect", "bad-response"]);

const WRITES: Record<string, (c: WriteCtx) => Promise<Response>> = {
  [`POST ${MARKETS}`]: addMarket, [`POST ${HIRE}`]: hire, [`POST ${UPDATE}`]: update, [`POST ${FIRE}`]: fire, [`POST ${REFRESH}`]: refresh,
  "POST /api/market/hire-division": hireDivision, "POST /api/market/remove-division": removeDivision,
};
const writeKey = (method: string, path: string) => (MARKET_ITEM.test(trim(path)) && method === "DELETE" ? "DELETE item" : `${method} ${trim(path)}`);
const isMarketWrite = (method: string, pathname: string) => Object.hasOwn(WRITES, writeKey(method, pathname)) || writeKey(method, pathname) === "DELETE item";
const isMarketPath = (pathname: string) => trim(pathname) === "/api/market" || trim(pathname).startsWith("/api/market/");

function failure(err: unknown, what: string): Response {
  if (err instanceof MarketError && UPSTREAM_CODES.has(err.code)) return fail(BAD_GATEWAY, err.message);
  if (err instanceof URIError) return fail(REASON_STATUS.invalid, "invalid name encoding");
  return errorResponse(err, what);
}

/** The module; `deps` (fetch, clock) are injectable so tests run with a fake market. */
export function makeMarketModule(deps: MarketDeps = {}): ApiModule {
  const reads = makeMarketReads(deps);
  const packs = makePackReads(deps);
  return {
    matches: isMarketPath,
    isWrite: isMarketWrite,
    async read(_db, url) {
      const path = trim(url.pathname);
      try {
        if (path === MARKETS) return Response.json(await reads.markets());
        if (path === INSTALLED) return Response.json(await reads.installed());
        if (path === LOCAL) return Response.json(await localMarket(deps));
        if (path === AGENTS) return Response.json(await reads.agents(url));
        if (path === PACKS) return Response.json(await packs.list(url));
        const pack = PACK_ITEM.exec(path);
        if (pack) return Response.json(await packs.detail(url, decodeURIComponent(pack[1]!)));
        const icon = ICON_ITEM.exec(path);
        if (icon) return await marketIcon(url, icon[1]!, deps);
        const agent = AGENT_ITEM.exec(path);
        if (agent) return Response.json(await reads.detail(url, decodeURIComponent(agent[1]!)));
        return fail(REASON_STATUS.not_found, `unknown endpoint ${path}`);
      } catch (err) {
        return failure(err, `GET ${path}`);
      }
    },
    async write(req, _db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isMarketWrite(req.method, pathname) });
      if (!checked.ok) return checked.res;
      const key = writeKey(req.method, pathname);
      const item = MARKET_ITEM.exec(trim(pathname));
      try {
        const body = checked.body ?? {};
        if (typeof body !== "object" || body === null || Array.isArray(body)) throw new CliError("body must be a JSON object");
        const ctx: WriteCtx = { body: body as Body, ifMatch: req.headers.get("if-match"), caller: callerOfRequest(req), deps, param: item ? decodeURIComponent(item[1]!) : undefined };
        return await (key === "DELETE item" ? removeMarket : WRITES[key]!)(ctx);
      } catch (err) {
        return failure(err, `${req.method} ${trim(pathname)}`);
      }
    },
  };
}

export const marketModule: ApiModule = makeMarketModule();
