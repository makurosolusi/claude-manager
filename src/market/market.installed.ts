import type { Config, RoleOrigin } from "../config/config.store.ts";
import { mapUpstream, type HiredMapping } from "../agents/agents.hire.ts";
import { isBundleEdited, type BundleRecord } from "../install/install.bundles.ts";
import { loadManifest } from "../install/install.manifest.ts";
import { replaceHiredRole } from "../roles/roles.service.ts";
import { readBlob } from "./market.cache.ts";
import type { InstalledRef, MarketEntry } from "./market.types.ts";
import { upstreamName } from "./market.verify.ts";

/** A pool agent hired from a market, as read from its `origin` (the one source of truth; there is no lockfile). */
export interface MarketInstall {
  name: string;
  /** "host/author/slug". */
  ref: string;
  /** "author/slug". */
  id: string;
  version: string;
  /** The market it came from; undefined when it was removed from config.json since. */
  market: MarketEntry | undefined;
  origin: RoleOrigin;
}

/** Ref stored in `origin.ref` for an agent of `market`. */
export const marketRef = (market: MarketEntry, id: string): string => `${new URL(market.url).host}/${id}`;

/** Splits `host/author/slug`; the market is found by host. */
export function installOf(name: string, origin: RoleOrigin, markets: MarketEntry[]): MarketInstall {
  const cut = origin.ref.indexOf("/");
  const host = origin.ref.slice(0, cut);
  return {
    name, ref: origin.ref, id: origin.ref.slice(cut + 1), version: origin.version ?? "0.0.0", origin,
    market: markets.find((m) => new URL(m.url).host === host),
  };
}

/** Every agent in the pool that came from a market. */
export const marketInstalls = (config: Config, markets: MarketEntry[]): MarketInstall[] =>
  Object.entries(config.customRoles).flatMap(([name, r]) => (r.origin?.source === "market" ? [installOf(name, r.origin, markets)] : []));

/** The installs of one market as the update/revocation checks want them. */
export const refsOf = (installs: MarketInstall[]): InstalledRef[] => installs.map((i) => ({ id: i.id, version: i.version }));

/** The upstream agent as a role; with a bundle, its `skills` entry for the upstream name points at the local skill folder (`local`). */
export function mapMarketAgent(text: string, id: string, local: string, bundled: boolean): HiredMapping {
  const mapped = mapUpstream(text);
  const skills = mapped.extra?.skills;
  if (!bundled || !Array.isArray(skills)) return mapped;
  const up = upstreamName(text, id);
  return { ...mapped, extra: { ...mapped.extra, skills: skills.map((x) => (x === up ? local : x)) } };
}

/** What install recorded for the skill folder of role `name` (user scope); undefined when none was written. */
export async function bundleRecord(name: string): Promise<BundleRecord | undefined> {
  const { installs } = await loadManifest();
  return Object.values(installs).map((i) => i.bundles?.[name]).find((r) => r !== undefined);
}

/**
 * True when the copy differs from the verified version it was hired from (description, tier, tools, prompt, extras), or its skill folder was changed by hand.
 * Without the cached blob the baseline is unknown, so it counts as edited: never delete or overwrite what cannot be compared.
 */
export async function isEdited(config: Config, name: string): Promise<boolean> {
  const role = config.customRoles[name];
  if (!role?.origin) return false;
  const rec = role.origin.files ? await bundleRecord(name) : undefined;
  if (rec && (await isBundleEdited(rec))) return true;
  const blob = await readBlob(role.origin.upstreamSha256);
  if (!blob) return true;
  const pristine = replaceHiredRole(config, name, mapMarketAgent(new TextDecoder().decode(blob), installOf(name, role.origin, []).id, name, role.origin.files !== undefined), role.origin).customRoles[name]!;
  const shape = (r: typeof role) => JSON.stringify([r.description, r.tier, r.tools ?? null, r.prompt ?? null, r.extra ?? null]);
  return shape(pristine) !== shape(role);
}
