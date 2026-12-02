import type { AgentDetail, AgentSummary } from "../market/contract/contract.types.ts";

// Response shapes of /api/market/* (src/server/market.api.ts). Text that comes from a market (titles, summaries, reviews,
// reasons) is untrusted: the page renders it as plain text only.

export interface MarketView {
  name: string;
  url: string;
  host: string;
  keyId: string;
  /** SHA-256 of the pinned key, grouped for people to compare; shown when adding. */
  fingerprint: string;
  addedAt: string;
  /** Last successful refresh, null before the first. */
  fetchedAt: string | null;
  /** Agents in the cached catalogue. */
  agents: number;
}
export interface MarketsResponse { markets: MarketView[]; etag: string }

/** The market the owner is asked to trust; `fingerprint` is echoed back in the confirming POST. */
export interface MarketCandidateView {
  name: string; url: string; keyId: string; fingerprint: string; minClientVersion: string;
  /** Worker agents on the market's first list page; null when the list did not answer (the preview still works). */
  agents: number | null;
  /** The first page was full: there are more than `agents`. */
  agentsMore: boolean;
}
/** GET /api/market/local: an agent-market on this machine, offered on first run; `candidate` is null when none answers. */
export interface LocalMarketResponse { url: string; candidate: MarketCandidateView | null; added: boolean }

/** An agent of the pool that came from a market. */
export interface InstalledView {
  /** Local agent name. */
  name: string;
  id: string;
  market: { name: string; url: string } | null;
  version: string;
  /** Newest version in the cached catalogue. */
  latest: string | null;
  update: boolean;
  revoked: { reason: string; at: string } | null;
  /** The copy differs from what was hired: updates ask keep or take, fire asks for force. */
  edited: boolean;
  disabled: boolean;
}
export interface InstalledResponse { items: InstalledView[]; etag: string }

export interface InstalledMark { name: string; version: string; update: boolean }
export type AgentCard = AgentSummary & { installed: InstalledMark | null };
export interface CatalogueResponse {
  market: { name: string; url: string };
  items: AgentCard[];
  nextCursor: string | null;
  /** The market was unreachable; this is the last copy we have. */
  stale: boolean;
}

export interface ReviewView { id: string; handle: string; rating: number; body: string; version: string | null; createdAt: string }
export interface DownloadStats { total: number; daily: { day: string; installs: number }[] }
export interface DetailResponse {
  market: { name: string; url: string };
  agent: AgentDetail;
  installed: InstalledMark | null;
  /** Revocations that name this agent (a `null` version = the whole agent). */
  revoked: { version: string | null; reason: string; at: string }[];
  reviews: { items: ReviewView[]; nextCursor: string | null } | null;
  downloads: DownloadStats | null;
  /** Why reviews or download counts are missing (the market did not answer). */
  warnings: string[];
  stale: boolean;
}
