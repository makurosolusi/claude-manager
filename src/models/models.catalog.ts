import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { appDir, claudeStateFile } from "../app.paths.ts";
import { writeSecretFile } from "../claude/connection.file.ts";
import { DEFAULT_TIER_MODELS } from "../config/config.tiers.ts";
import { compareVersions, modelVersion, type ClaudeFamily } from "../roles/model.ids.ts";
import type { TiersCatalogStatus } from "../server/tiers.types.ts";

// The live model catalog: one merged list of the models the live sources name (models.sources.ts), kept in
// <appDir>/models.catalog.json by models.refresh.ts. The built-in DEFAULT_TIER_MODELS are a fallback only.

export { modelVersion };
/** "connection" = an Anthropic-type connection to another vendor (its list is not Anthropic's own): it lists, never confirms. */
export type ModelSourceName = "anthropic" | "openai" | "openrouter" | "claude-code" | "connection";
/** Tier families: think = opus, work = sonnet, basic = haiku. */
export type TierFamily = "opus" | "sonnet" | "haiku";
export type LatestIds = Record<TierFamily, string>;
export const TIER_FAMILIES: readonly TierFamily[] = ["opus", "sonnet", "haiku"];
/** USD per million tokens. */
export interface ModelPrice { in: number; out: number }

/** One model as one source lists it. */
export interface SourceModel { id: string; display_name: string | null; created_at: string | null; lifecycle: string | null; price?: ModelPrice }
/**
 * One source's answer; `models: null` = the source failed (unreachable, too big, not JSON), `why` says how. `key` is
 * stable per source ("conn:<entry id>" for a connection; default `name`), `label` is what the status shows (default `name`).
 * `absent` = nothing to read (no Claude Code cache): not a failure and not shown.
 */
export interface SourceResult { name: ModelSourceName; key?: string; label?: string; models: SourceModel[] | null; why?: string; absent?: boolean }
export const sourceKey = (r: SourceResult) => r.key ?? r.name;

export interface ModelInfo {
  id: string;
  family: ClaudeFamily | "other";
  display_name: string | null;
  created_at: string | null;
  lifecycle: string;
  price?: ModelPrice;
  sources: ModelSourceName[];
  /** Keys of the sources that list it (`SourceResult.key`); absent in files written before T-927 fix 1. */
  via?: string[];
  /** ISO time the catalog first saw it; null = listed on the first read of every source that names it (seeded, not new). */
  first_seen: string | null;
}

export interface ModelCatalog {
  version: 1;
  /** Last refresh attempt. */
  checked_at: string | null;
  /** Last refresh in which at least one source answered. */
  ok_at: string | null;
  /** One line per source: a connection under its own name, plus "openrouter" and "claude-code"; `why` when it failed. */
  sources: { name: string; ok: boolean; why?: string }[];
  /** Keys of the sources that have answered at least once: a source's first answer seeds silently. */
  seeded?: string[];
  models: ModelInfo[];
  /** Newest confirmed id per family ever resolved: a failed fetch never moves a tier back. */
  resolved: Partial<LatestIds>;
}

/** The live catalog is trusted this long after the last good refresh. */
export const CATALOG_TRUST_MS = 30 * 24 * 60 * 60 * 1000;
/** The catalog counts as live this long after the last good refresh (two refresh periods). */
export const CATALOG_LIVE_MS = 12 * 60 * 60 * 1000;
/** A model is "new" this long after the catalog first saw it. */
export const MODEL_NEW_MS = 14 * 24 * 60 * 60 * 1000;
/** Lifecycle words that keep a model out of "latest". */
const INACTIVE = new Set(["deprecated", "retired"]);
/** Sources that confirm an id is served to Claude Code (manager decision Q2): OpenRouter alone only announces it. */
const CONFIRMING = new Set<ModelSourceName>(["anthropic", "claude-code"]);
/** Field precedence when sources disagree; price prefers Claude Code's own billing cache. */
const FIELD_ORDER: readonly ModelSourceName[] = ["anthropic", "claude-code", "openrouter", "openai", "connection"];
const PRICE_ORDER: readonly ModelSourceName[] = ["claude-code", "openrouter", "anthropic", "openai", "connection"];

export const catalogPath = () => join(appDir(), "models.catalog.json");

export function modelFamily(id: string): ClaudeFamily | "other" {
  const v = modelVersion(id);
  if (v) return v.family;
  const m = id.toLowerCase();
  return (["opus", "sonnet", "haiku", "fable"] as const).find((f) => m.includes(f)) ?? "other";
}

export const isActive = (m: Pick<ModelInfo, "lifecycle">) => !INACTIVE.has(m.lifecycle.toLowerCase());
export const isConfirmed = (m: Pick<ModelInfo, "sources">) => m.sources.some((s) => CONFIRMING.has(s));
export const isNewModel = (m: Pick<ModelInfo, "first_seen">, now: number) => m.first_seen !== null && now - Date.parse(m.first_seen) < MODEL_NEW_MS;

/**
 * Merges source answers over the previous models. A previous model stays while any source that listed it failed or did
 * not answer this run. `seeding` (all sources, or per source) marks a first read: an id only seeding sources name is
 * not new (first_seen null).
 */
export function mergeSources(
  results: readonly SourceResult[], prev: readonly ModelInfo[], nowIso: string, seeding: boolean | ((r: SourceResult) => boolean),
): ModelInfo[] {
  const seeds = typeof seeding === "function" ? seeding : () => seeding;
  const before = new Map(prev.map((m) => [m.id, m]));
  const out = new Map<string, ModelInfo>();
  const rank = (order: readonly ModelSourceName[], r: SourceResult) => order.indexOf(r.name);
  const pick = <K extends keyof SourceModel>(id: string, key: K, order: readonly ModelSourceName[]) => {
    for (const r of [...results].sort((a, b) => rank(order, a) - rank(order, b))) {
      const v = r.models?.find((s) => s.id === id)?.[key];
      if (v != null) return v;
    }
    return undefined;
  };
  for (const r of results) {
    for (const s of r.models ?? []) {
      const m = out.get(s.id);
      if (m) {
        if (!m.sources.includes(r.name)) m.sources.push(r.name);
        if (!m.via!.includes(sourceKey(r))) m.via!.push(sourceKey(r));
        if (m.first_seen === null && !before.has(s.id) && !seeds(r)) m.first_seen = nowIso;
        continue;
      }
      const old = before.get(s.id);
      const price = pick(s.id, "price", PRICE_ORDER);
      out.set(s.id, {
        id: s.id,
        family: modelFamily(s.id),
        display_name: pick(s.id, "display_name", FIELD_ORDER) ?? null,
        created_at: pick(s.id, "created_at", FIELD_ORDER) ?? null,
        lifecycle: pick(s.id, "lifecycle", FIELD_ORDER) ?? "active",
        ...(price ? { price } : {}),
        sources: [r.name],
        via: [sourceKey(r)],
        first_seen: old ? old.first_seen : seeds(r) ? null : nowIso,
      });
    }
  }
  // By source key, so one failing connection does not keep the models another connection of its type stopped listing.
  // A model saved before `via` existed is matched by source name as before.
  const answeredKeys = new Set(results.filter((r) => r.models).map(sourceKey));
  const failedNames = new Set(results.filter((r) => !r.models).map((r) => r.name));
  const answeredNames = new Set(results.filter((r) => r.models).map((r) => r.name));
  const keep = (m: ModelInfo) => (m.via
    ? m.via.some((k) => !answeredKeys.has(k))
    : m.sources.some((s) => failedNames.has(s) || !answeredNames.has(s)));
  for (const m of prev) {
    if (!out.has(m.id) && keep(m)) out.set(m.id, m);
  }
  return [...out.values()].sort((a, b) => a.id.localeCompare(b.id));
}

type Rankable = Pick<ModelInfo, "id" | "lifecycle" | "created_at" | "sources">;

/** Newest active model of `family` (highest version, then later created_at, then the shorter id); null when none. */
export function latestInFamily(models: readonly Rankable[], family: ClaudeFamily, o: { confirmed?: boolean } = {}): string | null {
  let best: { m: Rankable; v: NonNullable<ReturnType<typeof modelVersion>> } | null = null;
  for (const m of models) {
    const v = modelVersion(m.id);
    if (!v || v.family !== family || !isActive(m) || (o.confirmed && !isConfirmed(m))) continue;
    const d = best ? compareVersions(v, best.v) || (Date.parse(m.created_at ?? "") || 0) - (Date.parse(best.m.created_at ?? "") || 0) || best.m.id.length - m.id.length : 1;
    if (d > 0) best = { m, v };
  }
  return best?.m.id ?? null;
}

/** The newer of two ids by version (the first when equal or unparsed). */
export function newerId(a: string, b: string | undefined): string {
  const va = modelVersion(a), vb = b ? modelVersion(b) : null;
  return vb && (!va || (va.family === vb.family && compareVersions(vb, va) > 0)) ? b! : a;
}

const fallbackIds = (): LatestIds => ({ opus: DEFAULT_TIER_MODELS.think, sonnet: DEFAULT_TIER_MODELS.work, haiku: DEFAULT_TIER_MODELS.basic });

/** Latest id per tier family: the live catalog (trusted 30 days), then Claude Code's cost cache, then the built-in table; never below `resolved`. */
export function resolveLatest(cat: ModelCatalog | null, claudeCodeIds: readonly string[], now: number): LatestIds {
  const live = cat?.ok_at && now - Date.parse(cat.ok_at) < CATALOG_TRUST_MS ? cat.models : [];
  const cc: Rankable[] = claudeCodeIds.map((id) => ({ id, lifecycle: "active", created_at: null, sources: ["claude-code"] }));
  const fb = fallbackIds();
  const out = {} as LatestIds;
  for (const f of TIER_FAMILIES) {
    const found = latestInFamily(live, f, { confirmed: true }) ?? latestInFamily(cc, f) ?? fb[f];
    out[f] = newerId(found, cat?.resolved[f]);
  }
  return out;
}

/** The status line the Models page shows. */
export function catalogStatus(cat: ModelCatalog | null, now: number): TiersCatalogStatus {
  if (!cat || cat.models.length === 0) return { state: "fallback", checked_at: cat?.checked_at ?? null, sources: cat?.sources ?? [] };
  const live = cat.ok_at !== null && now - Date.parse(cat.ok_at) < CATALOG_LIVE_MS;
  return { state: live ? "live" : "stale", checked_at: cat.checked_at, sources: cat.sources };
}

// Sync reads (the tier defaults are built synchronously) re-read a file only when its mtime or size moved.
const cache = new Map<string, { stamp: string; value: unknown }>();
function readCached<T>(path: string, parse: (text: string) => T | null): T | null {
  const st = statSync(path, { throwIfNoEntry: false });
  const stamp = st ? `${st.mtimeMs}:${st.size}` : "absent";
  const hit = cache.get(path);
  if (hit?.stamp === stamp) return hit.value as T | null;
  let value: T | null = null;
  try {
    value = st ? parse(readFileSync(path, "utf8")) : null;
  } catch {
    value = null; // unreadable or corrupt: the caller falls back
  }
  cache.set(path, { stamp, value });
  return value;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function parseCatalog(text: string): ModelCatalog | null {
  const raw = JSON.parse(text) as unknown;
  if (!isObj(raw) || raw.version !== 1 || !Array.isArray(raw.models) || !Array.isArray(raw.sources)) return null;
  const models = raw.models.filter((m): m is ModelInfo => isObj(m) && typeof m.id === "string" && Array.isArray(m.sources) && typeof m.lifecycle === "string");
  const r = isObj(raw.resolved) ? raw.resolved : {};
  const resolved = Object.fromEntries(TIER_FAMILIES.filter((f) => typeof r[f] === "string").map((f) => [f, r[f] as string]));
  const iso = (v: unknown) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : null);
  const seeded = Array.isArray(raw.seeded) ? { seeded: raw.seeded.filter((k): k is string => typeof k === "string") } : {};
  return { version: 1, checked_at: iso(raw.checked_at), ok_at: iso(raw.ok_at), sources: raw.sources.filter(isObj) as ModelCatalog["sources"], ...seeded, models, resolved };
}

/** The saved catalog; null when missing or corrupt (callers fall back). */
export const readCatalog = (): ModelCatalog | null => readCached(catalogPath(), parseCatalog);

/** Saves the catalog atomically, owner-only. */
export function writeCatalog(cat: ModelCatalog): void {
  writeSecretFile(catalogPath(), `${JSON.stringify(cat, null, 2)}\n`);
  cache.delete(catalogPath());
}

/** Claude Code's `additionalModelCostsCache` from ~/.claude.json (USD per million tokens); null when absent or unreadable. */
export function readClaudeCodeCosts(): Record<string, { inputTokens?: number; outputTokens?: number }> | null {
  return readCached(claudeStateFile(), (text) => {
    const c = (JSON.parse(text) as { additionalModelCostsCache?: unknown }).additionalModelCostsCache;
    return isObj(c) ? (c as Record<string, { inputTokens?: number; outputTokens?: number }>) : null;
  });
}

/** Latest id per tier family right now (sync; for config defaults). */
export function latestTierIds(now = Date.now()): LatestIds {
  return resolveLatest(readCatalog(), Object.keys(readClaudeCodeCosts() ?? {}), now);
}
