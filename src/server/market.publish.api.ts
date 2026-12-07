import { CliError, REASON_STATUS } from "../cli.error.ts";
import { auditChange, type Caller } from "../control/control.caller.ts";
import { loadConfig } from "../config/config.store.ts";
import { connectMarketToken, readMarketCredential, removeMarketToken } from "../market/market.credentials.ts";
import { asCliError } from "../market/market.error.ts";
import { asPublishError } from "../market/market.post.ts";
import { previewPackPublish, publishDivision, type PackPublishOptions } from "../market/market.publish.pack.ts";
import { previewAgentPublish, publishAgent, readRemoteAgent, type PublishOptions } from "../market/market.publish.ts";
import type { MarketDeps, MarketEntry } from "../market/market.types.ts";
import { assertAgentMayPublish, ownerOnly } from "../policy/policy.owner.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { isLocal } from "./claude.auth.api.ts";
import { makePublishedReads, marketTokenOf } from "./market.published.api.ts";
import { pickMarket } from "./market.read.api.ts";
import { errorResponse, fail, trim } from "./policy.api.ts";
import { checkWrite } from "./write.guard.ts";

// Publishing to a market (PLAN/plan.market-publish.md). Owner-only three ways (an agent may publish once the owner sets marketAgentPublish): the token writes refuse an agent caller; these writes refuse any
// request not from this computer; the hook asks on `market publish|token`; the credentials file is a guarded secret.
//   POST   /api/market/publish  {market?, agent | division, dryRun?, previewSha?, link?, major?, changelog?, slug?, title?, summary?, category?, tags?, license?}
//   PUT    /api/market/token    {market?, token}   checked on the market (/v1/me) before it is saved; the token goes in, never out
//   DELETE /api/market/token    {market?}
//   GET    /api/market/published?market   badges (market.published.api.ts)

export const PUBLISH_PATH = "/api/market/publish";
export const TOKEN_PATH = "/api/market/token";
export const PUBLISHED_PATH = "/api/market/published";
const FORBIDDEN = 403;

type Body = Record<string, unknown>;
const str = (v: unknown, field: string): string | undefined => {
  if (v !== undefined && typeof v !== "string") throw new CliError(`${field} must be a string`);
  return v;
};
const bool = (v: unknown, field: string): boolean => {
  if (v !== undefined && typeof v !== "boolean") throw new CliError(`${field} must be true or false`);
  return v === true;
};
function tags(v: unknown): string[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || !v.every((t) => typeof t === "string")) throw new CliError("tags must be a list of strings");
  return v;
}

/** A failure with the CliError's machine code; the publish mapping runs first, so "token-refused" and the wait survive. */
function failure(err: unknown, what: string): Response {
  const e = asCliError(asPublishError(err, what));
  if (e instanceof CliError) return Response.json({ error: e.message, ...(e.code ? { code: e.code } : {}) }, { status: REASON_STATUS[e.reason] });
  return errorResponse(e, what);
}

/** The agent.md the market holds for `id` (the last publish, for the page's diff); null when unknown or unreadable. */
async function previousFile(market: MarketEntry, id: string | null, deps: MarketDeps): Promise<string | null> {
  const token = readMarketCredential(market.url)?.token;
  if (!id || !token) return null;
  return readRemoteAgent(market, token, id, deps).then((r) => r?.agentMd ?? null, () => null); // the diff is a help, not a gate
}

/** Runs a real publish and writes an agent caller's audit line `market-publish:<name>@<version>` (version "?" when it failed). */
async function audited<R extends { outcome: string; version?: string }>(caller: Caller | undefined, name: string, run: () => Promise<R>): Promise<R> {
  let result: R | undefined;
  try {
    return (result = await run());
  } finally {
    if (caller) auditChange(caller, `market-publish:${name}@${result?.version ?? "?"}`, result?.outcome === "published");
  }
}

async function publish(body: Body, deps: MarketDeps, caller: Caller | undefined): Promise<Response> {
  const config = await loadConfig();
  const market = pickMarket(config.markets ?? [], str(body.market, "market") ?? null);
  const agent = str(body.agent, "agent");
  const division = str(body.division, "division");
  if (Boolean(agent) === Boolean(division)) throw new CliError("give exactly one of agent or division");
  const dry = bool(body.dryRun, "dryRun");
  const previewSha = str(body.previewSha, "previewSha");
  if (!dry && !previewSha) throw new CliError("previewSha: required; run a dry run first and confirm what it showed");
  if (!dry) assertAgentMayPublish(config, caller, { major: bool(body.major, "major"), hasToken: readMarketCredential(market.url) !== undefined });
  const common = { major: bool(body.major, "major"), link: bool(body.link, "link"), changelog: str(body.changelog, "changelog"), license: str(body.license, "license"), slug: str(body.slug, "slug"), category: str(body.category, "category"), tags: tags(body.tags) };
  if (agent) {
    const opts: PublishOptions = { ...common, title: str(body.title, "title"), summary: str(body.summary, "summary") };
    if (!dry) return Response.json({ result: await audited(caller, agent, () => publishAgent(market, agent, { ...opts, previewSha: previewSha! }, deps)) });
    const preview = await previewAgentPublish(market, agent, opts, deps);
    return Response.json({ preview, previous: await previousFile(market, preview.id, deps) });
  }
  const opts: PackPublishOptions = common;
  if (dry) return Response.json({ preview: await previewPackPublish(market, division!, opts, deps) });
  return Response.json({ result: await audited(caller, division!, () => publishDivision(market, division!, { ...opts, previewSha: previewSha! }, deps)) });
}

const isWrite = (method: string, p: string) => (method === "POST" && trim(p) === PUBLISH_PATH) || ((method === "PUT" || method === "DELETE") && trim(p) === TOKEN_PATH);

/** The module; `deps` (fetch, clock) are injectable so tests run with a fake market. Registered before the market module. */
export function makeMarketPublishModule(deps: MarketDeps = {}): ApiModule {
  const published = makePublishedReads(deps);
  async function token(req: Request, body: Body): Promise<Response> {
    const market = pickMarket((await loadConfig()).markets ?? [], str(body.market, "market") ?? null);
    // The market's answer depends on the token: the cache is dropped once the change is made. A `market token set` in a
    // terminal is another process; this cache then refreshes on its 60 s age.
    if (req.method === "DELETE") {
      const removed = removeMarketToken(market.url);
      published.clear();
      return Response.json({ removed, token: marketTokenOf(market.url) });
    }
    const raw = str(body.token, "token");
    if (!raw) throw new CliError("token: required");
    await connectMarketToken(market, raw, deps);
    published.clear();
    return Response.json({ token: marketTokenOf(market.url) });
  }
  return {
    matches: (p) => [PUBLISH_PATH, TOKEN_PATH, PUBLISHED_PATH].includes(trim(p)),
    isWrite,
    read: (_db, url) => {
      if (trim(url.pathname) !== PUBLISHED_PATH) return fail(REASON_STATUS.not_found, `unknown endpoint ${trim(url.pathname)}`);
      return published.read(url).then((v) => Response.json(v, { headers: { "Cache-Control": "no-store" } }), (err) => failure(err, `GET ${PUBLISHED_PATH}`));
    },
    async write(req, _db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWrite(req.method, pathname) });
      if (!checked.ok) return checked.res;
      try {
        if (trim(pathname) === TOKEN_PATH) ownerOnly(callerOfRequest(req), "set the market publish token");
        if (!isLocal(req, new URL(req.url), port)) return Response.json({ error: "Publish from the computer that runs claude-manager", code: "local-only" }, { status: FORBIDDEN });
        const body = checked.body ?? {};
        if (typeof body !== "object" || body === null || Array.isArray(body)) throw new CliError("body must be a JSON object");
        return await (trim(pathname) === TOKEN_PATH ? token(req, body as Body) : publish(body as Body, deps, callerOfRequest(req)));
      } catch (err) {
        return failure(err, `${req.method} ${trim(pathname)}`);
      }
    },
  };
}

export const marketPublishModule: ApiModule = makeMarketPublishModule();
