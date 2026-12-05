import { CliError, REASON_STATUS } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import { connectMarketToken, marketTokenView, readMarketCredential, removeMarketToken, type CredentialView } from "../market/market.credentials.ts";
import { asCliError } from "../market/market.error.ts";
import { marketAuthed } from "../market/market.post.ts";
import { previewPackPublish, publishDivision, type PackPublishOptions } from "../market/market.publish.pack.ts";
import { renderAgentDraft } from "../market/market.publish.render.ts";
import { asPublishError, previewAgentPublish, publishAgent, readRemoteAgent, type PublishOptions } from "../market/market.publish.ts";
import { listPublished, uploadSha, type PublishedLink } from "../market/market.published.ts";
import type { MarketDeps, MarketEntry } from "../market/market.types.ts";
import { ownerOnly } from "../policy/policy.owner.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { isLocal } from "./claude.auth.api.ts";
import { pickMarket } from "./market.read.api.ts";
import { errorResponse, fail, trim } from "./policy.api.ts";
import { isPrivacy } from "./privacy.state.ts";
import { checkWrite } from "./write.guard.ts";

// Publishing to a market (PLAN/plan.market-publish.md). Owner-only three ways: these writes refuse an agent caller and any
// request not from this computer; the hook asks on `market publish|token`; the credentials file is a guarded secret.
//   POST   /api/market/publish  {market?, agent | division, dryRun?, previewSha?, link?, major?, changelog?, slug?, title?, summary?, category?, tags?, license?}
//   PUT    /api/market/token    {market?, token}   checked on the market (/v1/me) before it is saved; the token goes in, never out
//   DELETE /api/market/token    {market?}
//   GET    /api/market/published?market   badges: local links and hashes, plus the market's own state (cached 60 s)

export const PUBLISH_PATH = "/api/market/publish";
export const TOKEN_PATH = "/api/market/token";
export const PUBLISHED_PATH = "/api/market/published";
export const PUBLISHED_TTL_MS = 60_000;
const FORBIDDEN = 403;

/** One local agent or division the market knows from here. `changed`: edited since the last publish; `review`: waiting for a moderator. */
export interface PublishedBadge {
  kind: PublishedLink["kind"];
  local: string;
  id: string;
  version: string;
  state: "published" | "changed" | "review" | "missing";
  /** Newest version on the market; null when the market was not asked (no token) or did not answer. */
  latestVersion: string | null;
  /** The listing on the market's site. */
  url: string;
}
export interface PublishedResponse { market: string; items: PublishedBadge[]; token: CredentialView; stale: boolean }

/** The token view for a page: in privacy mode the handle and last4 are hidden. */
export const tokenView = (c: CredentialView): CredentialView => (isPrivacy() ? { ...c, handle: null, last4: null } : c);
export const marketTokenOf = (url: string): CredentialView => tokenView(marketTokenView(url));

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

/** A failure with the CliError's machine code, so the page can offer "Link to existing" or show the wait. */
function failure(err: unknown, what: string): Response {
  const e = asPublishError(asCliError(err), what);
  if (e instanceof CliError) return Response.json({ error: e.message, ...(e.code ? { code: e.code } : {}) }, { status: REASON_STATUS[e.reason] });
  return errorResponse(e, what);
}

async function publish(body: Body, deps: MarketDeps): Promise<Response> {
  const market = pickMarket((await loadConfig()).markets ?? [], str(body.market, "market") ?? null);
  const agent = str(body.agent, "agent");
  const division = str(body.division, "division");
  if (Boolean(agent) === Boolean(division)) throw new CliError("give exactly one of agent or division");
  const dry = bool(body.dryRun, "dryRun");
  const previewSha = str(body.previewSha, "previewSha");
  if (!dry && !previewSha) throw new CliError("previewSha: required; run a dry run first and confirm what it showed");
  const common = { major: bool(body.major, "major"), link: bool(body.link, "link"), changelog: str(body.changelog, "changelog"), license: str(body.license, "license"), slug: str(body.slug, "slug") };
  if (agent) {
    const opts: PublishOptions = { ...common, title: str(body.title, "title"), summary: str(body.summary, "summary"), category: str(body.category, "category"), tags: tags(body.tags) };
    if (dry) {
      const preview = await previewAgentPublish(market, agent, opts, deps);
      return Response.json({ preview, previous: await previousFile(market, preview.id, deps) });
    }
    return Response.json({ result: await publishAgent(market, agent, { ...opts, previewSha: previewSha! }, deps) });
  }
  const opts: PackPublishOptions = { ...common, category: str(body.category, "category"), tags: tags(body.tags) };
  if (dry) return Response.json({ preview: await previewPackPublish(market, division!, opts, deps) });
  return Response.json({ result: await publishDivision(market, division!, { ...opts, previewSha: previewSha! }, deps) });
}

/** The agent.md the market holds for `id` (the last publish, for the page's diff); null when unknown or unreadable. */
async function previousFile(market: MarketEntry, id: string | null, deps: MarketDeps): Promise<string | null> {
  const token = readMarketCredential(market.url)?.token;
  if (!id || !token) return null;
  return readRemoteAgent(market, token, id, deps).then((r) => r?.agentMd ?? null, () => null); // the diff is a help, not a gate
}

interface RemoteItem { id: string; latestVersion: string | null; review: string | null }

/** The owner's agents and packs on the market, one call each; null without a token. */
async function remoteItems(market: MarketEntry, deps: MarketDeps): Promise<RemoteItem[] | null> {
  const token = readMarketCredential(market.url)?.token;
  if (!token) return null;
  const [agents, packs] = await Promise.all(["/v1/me/agents", "/v1/me/packs"].map((p) => marketAuthed(market.url, p, { token, deps }).then((r) => r.json as { items?: unknown[] } | undefined)));
  const rows = [...(agents?.items ?? []), ...(packs?.items ?? [])] as { id?: unknown; latestVersion?: unknown; versions?: { review?: unknown }[] }[];
  return rows.filter((r) => typeof r.id === "string").map((r) => ({
    id: r.id as string, latestVersion: typeof r.latestVersion === "string" ? r.latestVersion : null, review: typeof r.versions?.[0]?.review === "string" ? (r.versions[0].review as string) : null,
  }));
}

export function makePublishedReads(deps: MarketDeps) {
  const cache = new Map<string, { at: number; items: RemoteItem[] | null }>();
  const now = () => (deps.now?.() ?? new Date()).getTime();
  return async (url: URL): Promise<PublishedResponse> => {
    const config = await loadConfig();
    const market = pickMarket(config.markets ?? [], url.searchParams.get("market"));
    let stale = false;
    let hit = cache.get(market.url);
    const links = listPublished().filter((l) => l.market === market.url);
    // A publish since the last read (here, or the CLI) makes the cached remote list out of date: it would call the new link missing.
    const newest = Math.max(0, ...links.map((l) => Date.parse(l.at) || 0));
    if (!hit || now() - hit.at > PUBLISHED_TTL_MS || hit.at < newest) {
      try {
        hit = { at: now(), items: await remoteItems(market, deps) };
        cache.set(market.url, hit);
      } catch {
        stale = true; // the market did not answer: local badges still show; the page says the remote state is unknown
      }
    }
    const remote = hit?.items ?? null;
    const items = links.map((l): PublishedBadge => {
      const r = remote?.find((x) => x.id.toLowerCase() === l.id.toLowerCase());
      let current: string | null = null;
      if (l.kind === "agent") {
        try {
          current = uploadSha(renderAgentDraft(config, l.local).agentMd);
        } catch {
          current = null; // the agent was removed or is no longer publishable: shown as published, nothing to compare
        }
      }
      const state = remote && !r ? "missing" : (r?.review ?? (l.status === "review" ? "pending" : null)) === "pending" ? "review" : current && l.sha256 && current !== l.sha256 ? "changed" : "published";
      return { kind: l.kind, local: l.local, id: l.id, version: l.version, state, latestVersion: r?.latestVersion ?? null, url: `${market.url}/${l.kind === "pack" ? "packs" : "agents"}/${l.id}` };
    });
    return { market: market.url, items, token: marketTokenOf(market.url), stale };
  };
}

async function token(req: Request, body: Body, deps: MarketDeps): Promise<Response> {
  const market = pickMarket((await loadConfig()).markets ?? [], str(body.market, "market") ?? null);
  if (req.method === "DELETE") return Response.json({ removed: removeMarketToken(market.url), token: marketTokenOf(market.url) });
  const raw = str(body.token, "token");
  if (!raw) throw new CliError("token: required");
  await connectMarketToken(market, raw, deps);
  return Response.json({ token: marketTokenOf(market.url) });
}

const isWrite = (method: string, p: string) => (method === "POST" && trim(p) === PUBLISH_PATH) || ((method === "PUT" || method === "DELETE") && trim(p) === TOKEN_PATH);

/** The module; `deps` (fetch, clock) are injectable so tests run with a fake market. Registered before the market module. */
export function makeMarketPublishModule(deps: MarketDeps = {}): ApiModule {
  const published = makePublishedReads(deps);
  return {
    matches: (p) => [PUBLISH_PATH, TOKEN_PATH, PUBLISHED_PATH].includes(trim(p)),
    isWrite,
    read: (_db, url) => {
      if (trim(url.pathname) !== PUBLISHED_PATH) return fail(REASON_STATUS.not_found, `unknown endpoint ${trim(url.pathname)}`);
      return published(url).then((v) => Response.json(v, { headers: { "Cache-Control": "no-store" } }), (err) => failure(err, `GET ${PUBLISHED_PATH}`));
    },
    async write(req, _db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWrite(req.method, pathname) });
      if (!checked.ok) return checked.res;
      try {
        ownerOnly(callerOfRequest(req), trim(pathname) === TOKEN_PATH ? "set the market publish token" : "publish to a market");
        if (!isLocal(req, new URL(req.url), port)) return Response.json({ error: "Publish from the computer that runs claude-manager", code: "local-only" }, { status: FORBIDDEN });
        const body = checked.body ?? {};
        if (typeof body !== "object" || body === null || Array.isArray(body)) throw new CliError("body must be a JSON object");
        return await (trim(pathname) === TOKEN_PATH ? token(req, body as Body, deps) : publish(body as Body, deps));
      } catch (err) {
        return failure(err, `${req.method} ${trim(pathname)}`);
      }
    },
  };
}

export const marketPublishModule: ApiModule = makeMarketPublishModule();
