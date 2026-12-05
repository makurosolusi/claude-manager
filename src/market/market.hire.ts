import { type HirePreview, hireName, mapUpstream, originOf, previewHire, slugName, type HiredMapping } from "../agents/agents.hire.ts";
import { CliError } from "../cli.error.ts";
import type { ConfigBuild } from "../config/config.apply.ts";
import { type Config, loadConfig } from "../config/config.store.ts";
import { assignToDivisions } from "../divisions/divisions.service.ts";
import { addHiredRole } from "../roles/roles.service.ts";
import { fetchVerifiedVersion, refreshCatalogue, type VerifiedVersion } from "./market.client.ts";
import { assertAgentId, asCliError } from "./market.error.ts";
import { marketRef } from "./market.installed.ts";
import type { MarketDeps, MarketEntry } from "./market.types.ts";

/** What the owner confirms before hiring from a market: the shared hire preview plus the verified version's facts. */
export interface MarketHirePreview extends HirePreview {
  market: { name: string; id: string; version: string; sha256: string; size: number; stale: boolean };
}

export interface HirePlan {
  market: MarketEntry;
  id: string;
  version: string;
  ref: string;
  verified: VerifiedVersion;
  preview: MarketHirePreview;
}

/** The newest version the market lists for `id`; 404 when it lists none. */
export async function latestVersion(market: MarketEntry, id: string, deps: MarketDeps = {}): Promise<string> {
  const { catalogue } = await refreshCatalogue(market, deps).catch((err) => { throw asCliError(err); });
  const latest = catalogue.agents[id]?.latestVersion;
  if (!latest) throw new CliError(`${market.name} lists no agent ${id}`, 1, "not_found");
  return latest;
}

/** `slug`, then `slug-author` when that is taken, then -2, -3 (hireName). An explicit `asName` is checked by previewHire. */
export function localName(config: Config, ref: string, id: string, asName?: string): string {
  if (asName !== undefined) return asName;
  const [author, slug] = id.split("/") as [string, string];
  const plain = hireName(config, ref, slug);
  return plain === slugName(slug) ? plain : hireName(config, ref, `${slug}-${author}`);
}

/**
 * Fetches and verifies a version (nothing is installed) and builds the preview. `version` defaults to the newest listed one.
 * Refusals (bad signature, hash, tools mismatch, revoked version) come back as CliErrors with the market's reason.
 */
export async function planHire(market: MarketEntry, id: string, o: { version?: string; as?: string } = {}, deps: MarketDeps = {}): Promise<HirePlan> {
  assertAgentId(id);
  const version = o.version ?? (await latestVersion(market, id, deps));
  const verified = await fetchVerifiedVersion(market, id, version, deps).catch((err) => { throw asCliError(err); });
  const config = await loadConfig();
  const ref = marketRef(market, id);
  const name = localName(config, ref, id, o.as);
  const base = previewHire(config, { source: "market", ref }, verified.text, name);
  const { sha256, size } = verified.manifest;
  return { market, id, version, ref, verified, preview: { ...base, market: { name: market.name, id, version, sha256, size, stale: verified.stale } } };
}

/** Config transform of a hire onto `divisions` (ids; none = no team); `done` is filled when it ran. The name is chosen again under the lock, against the config as it is then. */
export function marketHireBuild(plan: HirePlan, asName?: string, divisions?: unknown): { build: ConfigBuild; done: { name: string; mapped?: HiredMapping } } {
  const done: { name: string; mapped?: HiredMapping } = { name: "" };
  const build: ConfigBuild = (config) => {
    const { text, manifest } = plan.verified;
    done.name = localName(config, plan.ref, plan.id, asName);
    done.mapped = mapUpstream(text);
    const origin = { ...originOf({ source: "market", ref: plan.ref, version: plan.version }, text), upstreamSha256: manifest.sha256 };
    return assignToDivisions(addHiredRole(config, done.name, done.mapped, origin), done.name, divisions);
  };
  return { build, done };
}
