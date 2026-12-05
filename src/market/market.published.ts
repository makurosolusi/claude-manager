import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { atomicWrite } from "../server/workspace.atomic.ts";
import { withFileLock } from "../storage/file.lock.ts";
import { sha256 } from "../storage/json.file.ts";
import { normalizeMarketUrl } from "./market.fetch.ts";

// What this machine published where: one link per (market, kind, local name) in <appDir>/market/published.json. The
// hash is of the exact bytes uploaded, so an unchanged agent or division has nothing to publish.

export type PublishedKind = "agent" | "pack";
/** `review`: the market queued the version for a moderator; a division waits for it before the pack goes up. */
export type PublishedStatus = "listed" | "review";

export interface PublishedLink {
  kind: PublishedKind;
  /** Market base URL (normalised). */
  market: string;
  /** Local agent name or division id. */
  local: string;
  /** "author/slug" on the market. */
  id: string;
  /** Last version this machine published or linked; "0.0.0" when linked to an agent with no version yet. */
  version: string;
  /** sha256 of what was uploaded for `version`; "" when linked and not uploaded from here yet. */
  sha256: string;
  status: PublishedStatus;
  /** Agent: tools and tier of `version`, for the version rule. Pack: member ids. */
  tools?: string[];
  tier?: string;
  members?: string[];
  at: string;
}

interface PublishedFile { links: PublishedLink[] }

export const publishedPath = (): string => join(appDir(), "market", "published.json");

function load(): PublishedFile {
  const path = publishedPath();
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { links: [] };
    throw new CliError(`cannot read ${path}: ${(err as Error).message}`, 1, "server");
  }
  try {
    const parsed = JSON.parse(text) as Partial<PublishedFile>;
    return { links: Array.isArray(parsed.links) ? parsed.links : [] };
  } catch (err) {
    throw new CliError(`${path} is not valid JSON (${(err as Error).message}); fix or delete it`, 1, "server");
  }
}

const same = (l: PublishedLink, market: string, kind: PublishedKind, local: string) => l.market === market && l.kind === kind && l.local === local;

/** Every saved link (for badges). */
export const listPublished = (): PublishedLink[] => load().links;

export function findPublished(marketUrl: string, kind: PublishedKind, local: string): PublishedLink | undefined {
  const market = normalizeMarketUrl(marketUrl);
  return load().links.find((l) => same(l, market, kind, local));
}

/** Saves (or replaces) the link of `link.market/kind/local`; the read-modify-write holds a file lock, so two runs never drop each other's link. */
export async function savePublished(link: PublishedLink): Promise<PublishedLink> {
  const clean = { ...link, market: normalizeMarketUrl(link.market) };
  const path = publishedPath();
  assertTestWriteSafe(path);
  mkdirSync(dirname(path), { recursive: true });
  await withFileLock(`${path}.lock`, async () => {
    const links = load().links.filter((l) => !same(l, clean.market, clean.kind, clean.local));
    try {
      atomicWrite(path, new TextEncoder().encode(`${JSON.stringify({ links: [...links, clean] }, null, 2)}\n`));
    } catch (err) {
      throw new Error(`write ${path}: ${(err as Error).message}`, { cause: err });
    }
  });
  return clean;
}

/** sha256 of an upload; the same value means the market already has these bytes. */
export const uploadSha = (text: string): string => sha256(text);

/** True when `sha` is what was last uploaded under `link`. */
export const isUnchanged = (link: PublishedLink | undefined, sha: string): boolean => Boolean(link?.sha256) && link!.sha256 === sha;

const SEMVER_CORE = /^(\d+)\.(\d+)\.(\d+)/;
export type Bump = "major" | "minor" | "patch";

/** `version` raised by one `bump` step (a prerelease tail is dropped). */
export function bumpVersion(version: string, bump: Bump): string {
  const m = SEMVER_CORE.exec(version);
  if (!m) throw new CliError(`version "${version}" is not semver`, 1, "conflict");
  const [maj, min, pat] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (bump === "major") return `${maj + 1}.0.0`;
  if (bump === "minor") return `${maj}.${min + 1}.0`;
  return `${maj}.${min}.${pat + 1}`;
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");

/**
 * The version rule: the first publish is 1.0.0; the owner may ask for major; for an agent a tools or tier change bumps
 * minor (for a pack, a roster change); anything else bumps patch.
 */
export function nextVersion(prev: Pick<PublishedLink, "version" | "tools" | "tier" | "members"> | undefined, next: { tools?: string[]; tier?: string; members?: string[] }, major = false): string {
  if (!prev || prev.version === "0.0.0") return "1.0.0";
  if (major) return bumpVersion(prev.version, "major");
  // Unknown on the previous side (a link to an agent published elsewhere) is not a change.
  const changed = (a?: string[], b?: string[]) => Boolean(a && b && !sameSet(a, b));
  const widened = changed(prev.tools, next.tools) || (next.tier !== undefined && prev.tier !== undefined && next.tier !== prev.tier) || changed(prev.members, next.members);
  return bumpVersion(prev.version, widened ? "minor" : "patch");
}
