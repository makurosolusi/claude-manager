import pkg from "../../package.json" with { type: "json" };
import type { BundleFile, SignedManifest, WellKnown } from "./contract/contract.types.ts";
import { parseIndex, parseSignedManifest, parseWellKnown } from "./contract/contract.validate.ts";
import { compareVersions } from "../update/update.service.ts";
import {
  installId, mergeIndex, readBlob, readCatalogue, readManifest, readWellKnown, writeBlob, writeCatalogue, writeManifest, writeWellKnown,
} from "./market.cache.ts";
import { marketGet, marketGetJson, normalizeMarketUrl } from "./market.fetch.ts";
import {
  MarketError, type Catalogue, type CatalogueResult, type InstalledRef, type MarketDeps, type MarketEntry,
} from "./market.types.ts";
import {
  assertClientSupported, assertNotRevoked, checkBundleBytes, checkBundleEntries, checkSkillName, checkSkillRules, fingerprint, keyToPin, revocationFor, verifyIndex, verifyVersion,
} from "./market.verify.ts";

const WELL_KNOWN_PATH = "/.well-known/agent-market.json";
/** Only these failures mean "market unreachable": the cache is served as stale. Anything else (a failed verification) is an error. */
const OFFLINE_CODES = new Set(["network", "status"]);

const clientVersion = (deps: MarketDeps) => deps.clientVersion ?? pkg.version;
const now = (deps: MarketDeps) => deps.now?.() ?? new Date();
const isOffline = (err: unknown): err is MarketError => err instanceof MarketError && OFFLINE_CODES.has(err.code);

async function headers(): Promise<Record<string, string>> {
  return { "X-Install-Id": await installId(), accept: "application/json" };
}

/** What the owner is asked to confirm when adding a market: its name and the key that would be pinned. */
export interface MarketCandidate {
  entry: MarketEntry;
  fingerprint: string;
  wellKnown: WellKnown;
}

/** Fetches the well-known document of `url` and returns the market with its key to pin; nothing is stored (the owner confirms first). */
export async function inspectMarket(url: string, deps: MarketDeps = {}): Promise<MarketCandidate> {
  const base = normalizeMarketUrl(url);
  const { json } = await marketGetJson(base, WELL_KNOWN_PATH, "wellKnown", { headers: await headers(), deps });
  let wellKnown: WellKnown;
  try {
    wellKnown = parseWellKnown(json);
  } catch (err) {
    throw new MarketError("unsupported", `${new URL(base).host}: not an agent market this client understands: ${(err as Error).message}`, { cause: err });
  }
  assertClientSupported(wellKnown, clientVersion(deps));
  const key = keyToPin(wellKnown);
  const entry: MarketEntry = { url: base, name: wellKnown.name, keyId: key.keyId, publicKey: key.publicKey, addedAt: now(deps).toISOString() };
  return { entry, fingerprint: fingerprint(key.publicKey), wellKnown };
}

/** The market's current well-known (kept on disk for offline rotation checks); falls back to the stored copy when unreachable. */
export async function loadWellKnown(market: MarketEntry, deps: MarketDeps = {}): Promise<WellKnown> {
  try {
    const { json } = await marketGetJson(market.url, WELL_KNOWN_PATH, "wellKnown", { headers: await headers(), deps });
    const wk = parseWellKnown(json);
    assertClientSupported(wk, clientVersion(deps));
    await writeWellKnown(market.url, wk);
    return wk;
  } catch (err) {
    const stored = isOffline(err) ? await readWellKnown(market.url) : undefined;
    if (!stored) throw err;
    return stored;
  }
}

/**
 * Refreshes the catalogue: `/v1/index?since=<etag>` with If-None-Match. A 304 keeps the cache; a fresh index must pass
 * its signature check before it replaces the cache. When the market is unreachable the cache is returned with `stale: true`
 * (no cache and no network throws). A failed verification always throws: it is never served as stale-but-fine.
 */
export async function refreshCatalogue(market: MarketEntry, deps: MarketDeps = {}): Promise<CatalogueResult> {
  const prev = await readCatalogue(market.url);
  try {
    const wk = await loadWellKnown(market, deps);
    const hdr = await headers();
    if (prev) hdr["If-None-Match"] = prev.etag;
    const path = prev ? `/v1/index?since=${encodeURIComponent(prev.etag)}` : "/v1/index";
    const { res, json } = await marketGetJson(market.url, path, "index", { headers: hdr, deps });
    if (res.status === 304 && prev) {
      const kept: Catalogue = { ...prev, fetchedAt: now(deps).toISOString() };
      await writeCatalogue(market.url, kept);
      return { catalogue: kept, stale: false };
    }
    let ix;
    try {
      ix = parseIndex(json);
    } catch (err) {
      throw new MarketError("bad-response", `${new URL(market.url).host}/v1/index: ${(err as Error).message}`, { cause: err });
    }
    await verifyIndex(market, wk, ix);
    const catalogue = mergeIndex(prev, ix, now(deps));
    await writeCatalogue(market.url, catalogue);
    return { catalogue, stale: false };
  } catch (err) {
    if (prev && isOffline(err)) return { catalogue: prev, stale: true, error: err.message };
    throw err;
  }
}

/** A version that passed every check; `text` is the agent.md content, already stored as a blob. */
export interface VerifiedVersion {
  manifest: SignedManifest;
  bytes: Uint8Array;
  text: string;
  /** The bundled skill's files with their verified bytes (empty without a bundle). */
  files: (BundleFile & { bytes: Uint8Array })[];
  /** The catalogue the revocation check used was served from cache because the market was unreachable. */
  stale: boolean;
}

/**
 * Fetches and verifies one version for hiring: manifest, file (size, sha256), manifest signature, tools equal the
 * manifest's, then the index signature and the revoked list. Refuses with a MarketError and writes nothing on any
 * failure. Works offline for a version whose manifest and blob were cached by an earlier hire.
 */
export async function fetchVerifiedVersion(market: MarketEntry, id: string, version: string, deps: MarketDeps = {}): Promise<VerifiedVersion> {
  const wk = await loadWellKnown(market, deps);
  const hdr = await headers();
  const base = `/v1/agents/${id}/versions/${encodeURIComponent(version)}`;
  let manifest: SignedManifest | undefined;
  try {
    const { json } = await marketGetJson(market.url, base, "manifest", { headers: hdr, deps });
    manifest = parseSignedManifest(json);
  } catch (err) {
    if (!isOffline(err)) throw err instanceof MarketError ? err : new MarketError("bad-response", `${new URL(market.url).host}${base}: ${(err as Error).message}`, { cause: err });
    manifest = await readManifest(market.url, id, version);
    if (!manifest) throw err;
  }
  if (manifest.id !== id || manifest.version !== version)
    throw new MarketError("id-mismatch", `${new URL(market.url).host}${base}: the manifest is for ${manifest.id}@${manifest.version}`);
  const bytes = (await readBlob(manifest.sha256)) ?? (await marketGet(market.url, `${base}/file`, "file", { headers: hdr, deps })).bytes;
  const text = await verifyVersion(market, wk, manifest, bytes);
  checkBundleEntries(manifest);
  const files: VerifiedVersion["files"] = [];
  for (const entry of manifest.files ?? []) {
    // The file route is looked up by path only; each segment is encoded, and the path was checked above.
    const route = `${base}/files/${entry.path.split("/").map(encodeURIComponent).join("/")}`;
    const fileBytes = (await readBlob(entry.sha256)) ?? (await marketGet(market.url, route, "file", { headers: hdr, deps })).bytes;
    checkBundleBytes(manifest, entry, fileBytes);
    files.push({ ...entry, bytes: fileBytes });
  }
  const skill = files.find((f) => f.path === "SKILL.md");
  if (skill) {
    checkSkillRules(manifest, skill.bytes); // first: a duplicate `name:` must not be read as the last one
    checkSkillName(manifest, text, skill.bytes);
  }
  const { catalogue, stale } = await refreshCatalogue(market, deps);
  assertNotRevoked(catalogue.revoked, id, version);
  await writeBlob(manifest.sha256, bytes);
  for (const f of files) await writeBlob(f.sha256, f.bytes);
  await writeManifest(market.url, manifest);
  return { manifest, bytes, text, files, stale };
}

export interface UpdateAvailable {
  id: string;
  installed: string;
  latest: string;
}

export interface MarketStatus {
  updates: UpdateAvailable[];
  /** Installed agents (or versions) the market revoked; M2 disables them. */
  revoked: { id: string; version: string; reason: string; at: string }[];
  stale: boolean;
  fetchedAt: string;
}

/** True when `latest` is a newer plain x.y.z than `installed`; anything it cannot compare (a prerelease tag) is not offered as an update. */
function isNewer(latest: string, installed: string): boolean {
  try {
    return compareVersions(latest, installed) > 0;
  } catch {
    return false; // compareVersions only reads x.y.z; ponytail: widen when the market lists prerelease versions
  }
}

/** Refreshes the catalogue and reports, for the installed market agents, newer versions and revocations (nothing is applied). */
export async function checkInstalled(market: MarketEntry, installed: InstalledRef[], deps: MarketDeps = {}): Promise<MarketStatus> {
  const { catalogue, stale } = await refreshCatalogue(market, deps);
  const updates: UpdateAvailable[] = [];
  const revoked: MarketStatus["revoked"] = [];
  for (const { id, version } of installed) {
    const hit = revocationFor(catalogue.revoked, id, version);
    if (hit) revoked.push({ id, version, reason: hit.reason, at: hit.at });
    const latest = catalogue.agents[id]?.latestVersion;
    if (latest && isNewer(latest, version)) updates.push({ id, installed: version, latest });
  }
  return { updates, revoked, stale, fetchedAt: catalogue.fetchedAt };
}
