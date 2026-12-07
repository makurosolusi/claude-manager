import type { AgentDetail, AgentSummary } from "../market/contract/contract.types.ts";
import type { PackDetail, PackMemberView, PackSummary } from "../market/contract/contract.pack.ts";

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
  /** The publish token: whether one is saved, its last four characters and the account handle (both null in privacy mode). */
  token: { set: boolean; last4: string | null; handle: string | null };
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

// Division packs (src/server/market.packs.api.ts). Pack text (names, purpose, rules) is untrusted market text: render it as plain text.

/** A pack card in the list; `installed` is the division of this pool that came from it (any version), else null. */
export type PackCard = PackSummary & { installed: { divisionId: string; version: string } | null };
/** GET /api/market/packs: one page of the market's packs. */
export interface PackListView { market: { name: string; url: string }; items: PackCard[]; nextCursor: string | null }

/** A roster entry of a pack with its local state: `installed` is the agent already in the pool from the same market ref. */
export type PackMemberDetail = PackMemberView & { installed: InstalledMark | null; localName: string | null };
/** GET /api/market/packs/:author/:slug: the pack with per-member installed marks and the divisions of this pool that came from it. */
export interface PackDetailView {
  market: { name: string; url: string };
  pack: Omit<PackDetail, "memberList">;
  members: PackMemberDetail[];
  divisions: { id: string; version: string }[];
}

/** One agent of a pack hire as the owner confirms it; `hire` adds it, `reuse` keeps the one already in the pool. */
export interface PackMemberPlanView {
  id: string;
  /** Version the pack pins. */
  pinned: string;
  /** Version that ends up in the pool (the installed one for a reuse). */
  version: string;
  action: "hire" | "reuse";
  name: string;
  /** "reuse vX (pack pins vY)" or null. */
  note: string | null;
  tier: string;
  description: string;
  /** Null = no tools listed upstream, the copy gets every tool except Agent. */
  tools: { name: string; risk: "high" | "normal" }[] | null;
  /** Frontmatter keys and tools left out of the copy. */
  dropped: string[];
  droppedTools: string[];
}
/** POST /api/market/hire-division with dryRun: everything the hire would do, verified, nothing written. */
export interface PackHirePlanView {
  market: { name: string; url: string };
  pack: { id: string; version: string; name: string; purpose: string; rules: string };
  /** The id the division would get. */
  divisionId: string;
  members: PackMemberPlanView[];
  /** Roster members this claude-manager cannot match; the hire goes on without them. */
  warnings: string[];
}
/** POST /api/market/hire-division result (201). */
export interface PackHireResult { divisionId: string; hired: string[]; reused: string[]; warning: string | null; warnings: string[]; applied: number; etag: string }
/** POST /api/market/remove-division result: agents fired and agents kept with the reason. */
export interface PackRemoveResult { divisionId: string; fired: string[]; kept: { name: string; why: string }[]; applied: number; etag: string }
