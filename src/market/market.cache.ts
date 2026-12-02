import { mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import type { IndexResponse, SignedManifest, WellKnown } from "./contract/contract.types.ts";
import { parseSignedManifest, parseWellKnown } from "./contract/contract.validate.ts";
import { appDir } from "../app.paths.ts";
import { readJson, writeJson } from "../storage/json.file.ts";
import { sha256Hex } from "./contract/contract.signature.ts";
import type { Catalogue } from "./market.types.ts";

// Everything under appDir()/market/ (PLAN/plan.market-client.md §2). Files are read back through the contract parsers
// or a hash check, so a hand-edited or half-written cache is treated as missing, never trusted.

/** ponytail: one folder per host:port; two markets on one host under different paths would share a cache. Key by full URL if that appears. */
export const marketDir = (url: string) => join(appDir(), "market", new URL(url).host.replace(/[^a-z0-9.-]/gi, "_"));
const blobPath = (sha: string) => join(appDir(), "market", "blobs", `${sha}`);
const SHA256_HEX = /^[0-9a-f]{64}$/;
const INSTALL_ID_HEX = /^[0-9a-f]{32}$/;

/** Random 128-bit id, created on first market use; sent as `X-Install-Id` so a market counts unique installs without IPs. */
export async function installId(): Promise<string> {
  const path = join(appDir(), "market", "install-id");
  const have = (await Bun.file(path).exists()) ? (await Bun.file(path).text()).trim() : "";
  if (INSTALL_ID_HEX.test(have)) return have;
  const id = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex");
  await mkdir(join(appDir(), "market"), { recursive: true });
  await Bun.write(path, `${id}\n`);
  return id;
}

/** The last stored catalogue of a market, or undefined (missing or unreadable cache). */
export async function readCatalogue(url: string): Promise<Catalogue | undefined> {
  try {
    const c = await readJson<Catalogue>(join(marketDir(url), "catalogue.json"));
    if (!c || typeof c.etag !== "string" || typeof c.fetchedAt !== "string" || !c.agents || !Array.isArray(c.revoked)) return undefined;
    return c;
  } catch {
    return undefined; // a corrupt cache file is not an error: the next refresh rewrites it
  }
}

export async function writeCatalogue(url: string, c: Catalogue): Promise<void> {
  await mkdir(marketDir(url), { recursive: true });
  await writeJson(join(marketDir(url), "catalogue.json"), c);
}

/** Folds a verified (possibly delta) index into the previous catalogue; `revoked` is always the full list. */
export function mergeIndex(prev: Catalogue | undefined, ix: IndexResponse, now: Date): Catalogue {
  const agents = { ...(prev?.agents ?? {}) };
  for (const c of ix.changed) agents[c.id] = { latestVersion: c.latestVersion, updatedAt: c.updatedAt };
  return { etag: ix.etag, fetchedAt: now.toISOString(), agents, revoked: ix.revoked };
}

/** The well-known document as last fetched (needed offline to verify rotated keys), or undefined. */
export async function readWellKnown(url: string): Promise<WellKnown | undefined> {
  try {
    const raw = await readJson<unknown>(join(marketDir(url), "well-known.json"));
    return raw === undefined ? undefined : parseWellKnown(raw);
  } catch {
    return undefined;
  }
}

export async function writeWellKnown(url: string, wk: WellKnown): Promise<void> {
  await mkdir(marketDir(url), { recursive: true });
  await writeJson(join(marketDir(url), "well-known.json"), wk);
}

/** Stores a downloaded agent.md under its sha256; refuses bytes whose hash differs, so nothing unverified is written. */
export async function writeBlob(sha: string, bytes: Uint8Array): Promise<void> {
  if (!SHA256_HEX.test(sha) || sha256Hex(bytes) !== sha) throw new Error(`refusing to cache a blob that does not hash to ${sha}`);
  await mkdir(join(appDir(), "market", "blobs"), { recursive: true });
  const tmp = `${blobPath(sha)}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await Bun.write(tmp, bytes);
  await rename(tmp, blobPath(sha));
}

/** A cached agent.md, re-hashed on read; undefined when absent or it no longer hashes to `sha`. */
export async function readBlob(sha: string): Promise<Uint8Array | undefined> {
  if (!SHA256_HEX.test(sha)) return undefined;
  const file = Bun.file(blobPath(sha));
  if (!(await file.exists())) return undefined;
  const bytes = new Uint8Array(await file.arrayBuffer());
  return sha256Hex(bytes) === sha ? bytes : undefined;
}

const manifestPath = (url: string, id: string, version: string) => join(marketDir(url), "manifests", `${id.replace("/", "__")}@${version}.json`);

/** Keeps a verified manifest so a cached version can be hired offline. */
export async function writeManifest(url: string, m: SignedManifest): Promise<void> {
  await mkdir(join(marketDir(url), "manifests"), { recursive: true });
  await writeJson(manifestPath(url, m.id, m.version), m);
}

/** A cached manifest (re-parsed; its signature is re-verified by the caller), or undefined. */
export async function readManifest(url: string, id: string, version: string): Promise<SignedManifest | undefined> {
  try {
    const raw = await readJson<unknown>(manifestPath(url, id, version));
    return raw === undefined ? undefined : parseSignedManifest(raw);
  } catch {
    return undefined; // unreadable cache entry: treated as not cached
  }
}
