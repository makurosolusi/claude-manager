import type { ConnectionsPort } from "../host/connections.port.ts";
import { TIER_ALIAS_MAP } from "../roles/model.ids.ts";
import type { Tier } from "../config/config.tiers.ts";
import {
  mergeSources, readCatalog, readClaudeCodeCosts, resolveLatest, sourceKey, TIER_FAMILIES, writeCatalog,
  type LatestIds, type ModelCatalog, type ModelInfo, type SourceResult,
} from "./models.catalog.ts";
import { collectSources, type SourceDeps } from "./models.sources.ts";

// Refreshes the saved model catalog from the live sources: every REFRESH_INTERVAL_MS, or on demand at most once per
// FORCE_MIN_GAP_MS. The first run only seeds: nothing counts as new.

export const REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const FORCE_MIN_GAP_MS = 60_000;

export interface RefreshResult {
  /** Models first seen in this run (empty on the first run). */
  added: ModelInfo[];
  /** Tiers whose latest id moved; an auto tier should be re-applied. */
  latestChanged: Tier[];
  /** False when the run was skipped (not due yet, or another run in flight answered). */
  ran: boolean;
}

const TIER_OF: Record<string, Tier> = Object.fromEntries(Object.entries(TIER_ALIAS_MAP).map(([tier, family]) => [family, tier as Tier]));
let inFlight: Promise<RefreshResult> | null = null;

/** One refresh when due; concurrent callers share the run in flight. Never throws for a source failure. */
export function refreshCatalog(port: Pick<ConnectionsPort, "list">, now: number, o: { force?: boolean; deps?: SourceDeps } = {}): Promise<RefreshResult> {
  inFlight ??= run(port, now, o).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function run(port: Pick<ConnectionsPort, "list">, now: number, o: { force?: boolean; deps?: SourceDeps }): Promise<RefreshResult> {
  const prev = readCatalog();
  const since = prev?.checked_at ? now - Date.parse(prev.checked_at) : Infinity;
  if (since < (o.force ? FORCE_MIN_GAP_MS : REFRESH_INTERVAL_MS)) return { added: [], latestChanged: [], ran: false };
  const ccIds = () => Object.keys((o.deps?.claudeCodeCosts ?? readClaudeCodeCosts)() ?? {});
  const before = resolveLatest(prev, ccIds(), now);
  const results = await collectSources(port.list().entries.filter((e) => !e.paused), o.deps); // a paused entry is never called
  const nowIso = new Date(now).toISOString();
  const anyOk = results.some((r) => r.models !== null && !r.absent);
  // A source's first answer seeds silently. A file from before `seeded` existed seeds every source once.
  const seededBefore = new Set(prev?.seeded ?? []);
  const firstRead = (r: SourceResult) => !prev?.seeded || !seededBefore.has(sourceKey(r));
  const models = mergeSources(results, prev?.models ?? [], nowIso, firstRead);
  const sources = results.filter((r) => !r.absent).map((r) => ({ name: r.label ?? r.name, ok: r.models !== null, ...(r.why ? { why: r.why } : {}) }));
  const keys = new Set(results.map(sourceKey));
  const seeded = [...new Set([...seededBefore].filter((k) => keys.has(k)).concat(results.filter((r) => r.models !== null).map(sourceKey)))];
  const next: ModelCatalog = {
    version: 1, checked_at: nowIso, ok_at: anyOk ? nowIso : (prev?.ok_at ?? null), sources, seeded, models, resolved: prev?.resolved ?? {},
  };
  const after = resolveLatest(next, ccIds(), now);
  next.resolved = { ...after };
  writeCatalog(next);
  const known = new Set((prev?.models ?? []).map((m) => m.id));
  return {
    added: models.filter((m) => !known.has(m.id) && m.first_seen !== null),
    latestChanged: TIER_FAMILIES.filter((f) => before[f] !== after[f]).map((f) => TIER_OF[f]!),
    ran: true,
  };
}

/** Latest id per tier (think/work/basic) from `LatestIds`. */
export const latestByTier = (ids: LatestIds): Record<Tier, string> =>
  Object.fromEntries(TIER_FAMILIES.map((f) => [TIER_OF[f]!, ids[f]])) as Record<Tier, string>;
