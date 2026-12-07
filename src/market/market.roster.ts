import pkg from "../../package.json" with { type: "json" };
import type { Config } from "../config/config.store.ts";
import { BUILTIN_AGENTS, isPresetRole } from "../roles/roles.registry.ts";
import { compareVersions } from "../update/update.service.ts";
import { MarketError } from "./market.types.ts";

// A division's full team as the market lists it: every member, whether or not it was packaged with the pack. Contract
// shared with agent-market: `roster` on the pack publish body and the stored division version (`members` stays as it was).

export type RosterSource = "packaged" | "bundled" | "claude-code";

export interface RosterEntry {
  name: string;
  source: RosterSource;
  /** `packaged`: the bot listing published with the pack. */
  listingId?: string;
  /** `packaged`: that listing's version; `bundled`: the claude-manager version that published it. */
  version?: string;
  role?: string;
}

/** Owner-made bots that go up with the pack, by local name; absent id/version = not published yet (a dry run). */
export type PackagedBots = ReadonlyMap<string, { id: string; version: string } | undefined>;

const SOURCES: readonly string[] = ["packaged", "bundled", "claude-code"];
const APP_VERSION: string = pkg.version;

/**
 * Classifies each division member in order: packaged (owner-made, goes up), bundled (a claude-manager preset), claude-code
 * (a Claude Code built-in). A member that is none of these (hired from a market, or not in the pool) is returned in `unlisted`.
 */
export function buildRoster(config: Config, names: string[], packaged: PackagedBots, appVersion: string = APP_VERSION): { roster: RosterEntry[]; unlisted: { name: string; reason: string }[] } {
  const roster: RosterEntry[] = [];
  const unlisted: { name: string; reason: string }[] = [];
  for (const name of names) {
    const up = packaged.get(name);
    if (packaged.has(name)) roster.push({ name, source: "packaged", ...(up ? { listingId: up.id, version: up.version } : {}) });
    else if (BUILTIN_AGENTS.includes(name)) roster.push({ name, source: "claude-code" });
    else if (isPresetRole(config, name)) roster.push({ name, source: "bundled", version: appVersion });
    else unlisted.push({ name, reason: Object.hasOwn(config.customRoles, name) ? "hired from elsewhere; other authors' agents cannot be republished" : "not in the pool" });
  }
  return { roster, unlisted };
}

/** The `roster` of a market pack answer, validated; undefined for an older pack without one. */
export function parseRosterField(raw: unknown, where: string): RosterEntry[] | undefined {
  if (raw === undefined) return undefined;
  const bad = (why: string) => new MarketError("bad-response", `${where}.roster: ${why}`);
  if (!Array.isArray(raw)) throw bad("expected a list");
  return raw.map((e, i): RosterEntry => {
    const o = (e ?? {}) as Record<string, unknown>;
    if (typeof o.name !== "string" || !o.name || typeof o.source !== "string" || !SOURCES.includes(o.source)) throw bad(`entry ${i} needs a name and a known source`);
    const opt = (f: "listingId" | "version" | "role") => {
      if (o[f] === undefined) return {};
      if (typeof o[f] !== "string") throw bad(`entry ${i}: ${f} must be a string`);
      return { [f]: o[f] as string };
    };
    return { name: o.name, source: o.source as RosterSource, ...opt("listingId"), ...opt("version"), ...opt("role") };
  });
}

/**
 * The local roster of a hired division and what could not be matched. Packaged entries map to the agents hired from their
 * listing (`hiredByListing`). `roster` is not signed, so a bundled / claude-code entry is trusted only when its name is a
 * claude-manager preset (not a custom role that took its name) or a Claude Code built-in respectively; any other name
 * (an agent the owner or another market added locally) is dropped with a warning.
 */
export function resolveRoster(config: Config, entries: RosterEntry[], hiredByListing: ReadonlyMap<string, string>, appVersion: string = APP_VERSION): { names: string[]; warnings: string[] } {
  const names: string[] = [];
  const warnings: string[] = [];
  const add = (n: string) => { if (!names.includes(n)) names.push(n); };
  for (const e of entries) {
    if (e.source === "packaged") {
      const hired = e.listingId ? hiredByListing.get(e.listingId) : undefined;
      if (hired) add(hired);
      else warnings.push(`${e.name}: its packaged agent is not part of this pack's members`);
      continue;
    }
    const needs = e.source === "bundled" && e.version ? `update to ≥${e.version}` : "update claude-manager";
    const known = e.source === "bundled" ? isPresetRole(config, e.name) : BUILTIN_AGENTS.includes(e.name);
    if (!known) warnings.push(`${e.name}: not found in this claude-manager; ${needs}`);
    else {
      add(e.name);
      if (e.source === "bundled" && e.version && compareVersions(appVersion, e.version) < 0) warnings.push(`${e.name}: this claude-manager (${appVersion}) is older than ${e.version}, which published it; ${needs}`);
    }
  }
  return { names, warnings };
}
