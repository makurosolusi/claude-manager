import type { IndexResponse } from "./contract/contract.types.ts";

/** One added market in config.json (`markets`). The key is pinned on add (trust on first use). */
export interface MarketEntry {
  /** Base URL without a trailing slash. */
  url: string;
  name: string;
  /** Pinned signing key: later keys are accepted only through a rotation chain signed from it. */
  keyId: string;
  /** Base64 raw Ed25519 public key. */
  publicKey: string;
  addedAt: string;
}

/** Why a market refused something; `code` is stable for callers and tests, `message` is for people. */
export type MarketErrorCode =
  | "bad-url" | "network" | "status" | "too-large" | "redirect" | "bad-response"
  | "unsupported" | "key-unknown" | "bad-signature" | "size" | "sha256" | "tools-mismatch" | "id-mismatch"
  | "index-unsigned" | "bad-index-signature" | "revoked" | "bad-bundle";

export class MarketError extends Error {
  readonly status: number | undefined;
  constructor(
    readonly code: MarketErrorCode,
    message: string,
    options?: { cause?: unknown; /** HTTP status of a `status` failure. */ status?: number },
  ) {
    super(message, options);
    this.status = options?.status;
    this.name = "MarketError";
  }
}

/** Last verified `/v1/index` snapshot of one market: the latest version per agent and the full revoked list. */
export interface Catalogue {
  etag: string;
  /** ISO time of the last successful refresh. */
  fetchedAt: string;
  agents: Record<string, { latestVersion: string; updatedAt: string }>;
  revoked: IndexResponse["revoked"];
}

/** A catalogue read for display or checks; `stale` when the refresh failed and the cache was served instead. */
export interface CatalogueResult {
  catalogue: Catalogue;
  stale: boolean;
  /** Why the refresh failed (only with `stale`). */
  error?: string;
}

/** An installed market agent as the update/revocation checks see it (the role's `origin`). */
export interface InstalledRef {
  id: string;
  version: string;
}

/** Injected network and clock, so tests run with no network. */
export interface MarketDeps {
  fetchFn?: typeof fetch;
  now?: () => Date;
  /** Our own version, checked against the market's `minClientVersion`. */
  clientVersion?: string;
}
