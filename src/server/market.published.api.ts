import { loadConfig } from "../config/config.store.ts";
import { marketTokenView, readMarketCredential, type CredentialView } from "../market/market.credentials.ts";
import { marketAuthed } from "../market/market.post.ts";
import { renderAgentDraft } from "../market/market.publish.render.ts";
import { contentSha } from "../market/market.publish.ts";
import { listPublished, type PublishedLink } from "../market/market.published.ts";
import type { MarketDeps, MarketEntry } from "../market/market.types.ts";
import { pickMarket } from "./market.read.api.ts";
import { isPrivacy } from "./privacy.state.ts";

// GET /api/market/published: the badges. Local links and hashes, plus the market's own state from /v1/me/agents and
// /v1/me/packs (one call each, cached 60 s; a publish since the last read, or a token change, refreshes it).

export const PUBLISHED_TTL_MS = 60_000;
/** agent-market's page size for /v1/me/agents and /v1/me/packs (my.agents.api.ts MAX_AGENTS): a full page may leave ids out. */
export const ME_LIST_MAX = 50;

/**
 * One local agent or division the market knows from here. `changed`: edited since the last publish; `review`: waiting for a
 * moderator; `missing`: the market's complete list no longer has it (an id left out of a full page is unknown, never missing).
 */
export interface PublishedBadge {
  kind: PublishedLink["kind"];
  local: string;
  id: string;
  version: string;
  state: "published" | "changed" | "review" | "missing";
  /** Newest version on the market; null when unknown. */
  latestVersion: string | null;
  /** The listing on the market's site. */
  url: string;
}
export interface PublishedResponse { market: string; items: PublishedBadge[]; token: CredentialView; stale: boolean }

/** The token view for a page: in privacy mode the handle and last4 are hidden. */
export const marketTokenOf = (url: string): CredentialView => {
  const c = marketTokenView(url);
  return isPrivacy() ? { ...c, handle: null, last4: null } : c;
};

/** Where agent-market shows a listing (its src/web/lib/path.route.ts: agentHref, packHref). */
export const listingUrl = (market: string, kind: PublishedLink["kind"], id: string): string => `${market}/${kind === "pack" ? "divisions" : "market"}/${id}`;

interface RemoteItem { id: string; latestVersion: string | null; review: string | null }
/** The market's lists per kind; `complete` false when a list was a full page (ids beyond it are unknown, not missing). */
interface Remote { items: Map<string, RemoteItem>; complete: Record<PublishedLink["kind"], boolean> }

async function remoteState(market: MarketEntry, deps: MarketDeps): Promise<Remote | null> {
  const token = readMarketCredential(market.url)?.token;
  if (!token) return null;
  const [agents, packs] = await Promise.all(["/v1/me/agents", "/v1/me/packs"].map((p) =>
    marketAuthed(market.url, p, { token, deps }).then((r) => ((r.json as { items?: unknown[] } | undefined)?.items ?? []) as { id?: unknown; latestVersion?: unknown; versions?: { review?: unknown }[] }[])));
  const items = new Map<string, RemoteItem>();
  for (const r of [...agents!, ...packs!]) {
    if (typeof r.id !== "string") continue;
    const review = r.versions?.[0]?.review;
    items.set(r.id.toLowerCase(), { id: r.id, latestVersion: typeof r.latestVersion === "string" ? r.latestVersion : null, review: typeof review === "string" ? review : null });
  }
  return { items, complete: { agent: agents!.length < ME_LIST_MAX, pack: packs!.length < ME_LIST_MAX } };
}

function stateOf(l: PublishedLink, r: RemoteItem | undefined, remote: Remote | null, current: string | null): PublishedBadge["state"] {
  if (remote && !r && remote.complete[l.kind]) return "missing";
  if ((r?.review ?? (l.status === "review" ? "pending" : null)) === "pending") return "review";
  return current && l.sha256 && current !== l.sha256 ? "changed" : "published";
}

/** The reader with its cache; `clear` drops it (a token set or removed changes what the market would answer). */
export function makePublishedReads(deps: MarketDeps) {
  const cache = new Map<string, { at: number; remote: Remote | null }>();
  const now = () => (deps.now?.() ?? new Date()).getTime();
  const read = async (url: URL): Promise<PublishedResponse> => {
    const config = await loadConfig();
    const market = pickMarket(config.markets ?? [], url.searchParams.get("market"));
    let stale = false;
    let hit = cache.get(market.url);
    const links = listPublished().filter((l) => l.market === market.url);
    // A publish since the last read (here, or the CLI) makes the cached list out of date: it would call the new link missing.
    const newest = Math.max(0, ...links.map((l) => Date.parse(l.at) || 0));
    if (!hit || now() - hit.at > PUBLISHED_TTL_MS || hit.at < newest) {
      try {
        hit = { at: now(), remote: await remoteState(market, deps) };
        cache.set(market.url, hit);
      } catch {
        stale = true; // the market did not answer: local badges still show; the page says the remote state is unknown
      }
    }
    const remote = hit?.remote ?? null;
    const items = links.map((l): PublishedBadge => {
      const r = remote?.items.get(l.id.toLowerCase());
      let current: string | null = null;
      if (l.kind === "agent") {
        try {
          const d = renderAgentDraft(config, l.local);
          current = contentSha(d.agentMd, d.files);
        } catch {
          current = null; // the agent was removed or is no longer publishable: shown as published, nothing to compare
        }
      }
      return { kind: l.kind, local: l.local, id: l.id, version: l.version, state: stateOf(l, r, remote, current), latestVersion: r?.latestVersion ?? null, url: listingUrl(market.url, l.kind, l.id) };
    });
    return { market: market.url, items, token: marketTokenOf(market.url), stale };
  };
  return { read, clear: () => cache.clear() };
}
