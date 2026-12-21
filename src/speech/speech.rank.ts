import { canDo, SPEECH_PROVIDER_IDS, SPEECH_PROVIDERS } from "./speech.catalog.ts";
import { SPEECH_DEFAULTS } from "./speech.config.ts";
import { readUsage, usagePath } from "./speech.usage.ts";
import type { SpeechFail, SpeechProviderId, SpeechRole, UsageRow } from "./speech.types.ts";

// Automatic provider order (speech.auto): every provider that can do a role, best first, from the last STATS_DAYS days of
// the usage ledger. Reliable before unreliable, free (or the owner's own server) before paid, then faster, then the default
// order. A missing key, a cooldown or a refused key is still skipped at call time (speech.health.ts `plan`).

export interface RoleStats {
  calls: number;
  ok: number;
  p50Ms: number | null;
  lastOkAt: string | null;
  lastFail: { at: string; cls: SpeechFail } | null;
}

export const STATS_DAYS = 7;
const DAY_MS = 86_400_000;
/** Fewer calls than this say nothing about reliability. */
export const UNRELIABLE_MIN_CALLS = 3;
/** Below this share of successful calls a provider goes last. */
export const UNRELIABLE_OK_RATE = 0.8;
/** Latencies within one bucket count as equal. */
export const LATENCY_BUCKET_MS = 500;

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : Math.round((s[mid - 1]! + s[mid]!) / 2);
};

/** The record of `id` in `role` (null = both roles) over the STATS_DAYS days before `now`. */
export function statsOf(rows: readonly UsageRow[], id: SpeechProviderId, role: SpeechRole | null, now: number): RoleStats {
  const cut = now - STATS_DAYS * DAY_MS;
  const mine = rows.filter((r) => r.id === id && !r.try && (role === null || r.role === role) && Date.parse(r.at) >= cut);
  const ok = mine.filter((r) => r.ok);
  const fail = mine.findLast((r) => !r.ok);
  return {
    calls: mine.length,
    ok: ok.length,
    p50Ms: median(ok.flatMap((r) => (typeof r.ms === "number" ? [r.ms] : []))),
    lastOkAt: ok.at(-1)?.at ?? null,
    lastFail: fail ? { at: fail.at, cls: fail.cls ?? "network" } : null,
  };
}

const unreliable = (s: RoleStats | undefined): number => (s && s.calls >= UNRELIABLE_MIN_CALLS && s.ok / s.calls < UNRELIABLE_OK_RATE ? 1 : 0);
const tier = (id: SpeechProviderId): number => (SPEECH_PROVIDERS[id].free || SPEECH_PROVIDERS[id].keyUrl === null ? 0 : 1);
const defaultPlace = (id: SpeechProviderId, role: SpeechRole): number => {
  const i = SPEECH_DEFAULTS[role].indexOf(id);
  return i < 0 ? SPEECH_PROVIDER_IDS.length : i;
};

/** What a provider is ranked by, in order: unreliable (0/1), price tier (0 free or own, 1 paid), latency bucket (null = unknown), default place. */
export type RankKey = readonly [number, number, number | null, number];

export function rankKey(id: SpeechProviderId, role: SpeechRole, s: RoleStats | undefined): RankKey {
  return [unreliable(s), tier(id), s?.p50Ms == null ? null : Math.floor(s.p50Ms / LATENCY_BUCKET_MS), defaultPlace(id, role)];
}

/** Ascending: better first. Latency only compares two known figures; an unknown one counts as equal to any. */
export function byRank(a: RankKey, b: RankKey): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  if (a[2] !== null && b[2] !== null && a[2] !== b[2]) return a[2] - b[2];
  return a[3] - b[3];
}

/** Every provider that can do `role`, best first. */
export function rankOrder(role: SpeechRole, stats: (id: SpeechProviderId) => RoleStats | undefined): SpeechProviderId[] {
  const ids = SPEECH_PROVIDER_IDS.filter((id) => canDo(id, role));
  const keys = new Map(ids.map((id) => [id, rankKey(id, role, stats(id))]));
  return ids.sort((a, b) => byRank(keys.get(a)!, keys.get(b)!));
}

// Per-process cache of the ledger's last STATS_DAYS days: loaded once (fire-and-forget), then fed by appendUsage.
let cache: UsageRow[] = [];
let loading: Promise<void> | null = null;
const rowKey = (r: UsageRow) => `${r.at}|${r.id}|${r.role}|${r.ok}`;

/** Adds one new ledger row to the cache. */
export function noteUsage(row: UsageRow, now = Date.now()): void {
  const cut = now - STATS_DAYS * DAY_MS;
  cache = [...cache.filter((r) => Date.parse(r.at) >= cut), row];
}

/** Clears the cache (tests). */
export function resetStatsCache(): void {
  cache = [];
  loading = null;
}

/** Stats per provider and role from the cache; undefined before the first load lands or when a provider has no calls. */
export function cachedStats(now = Date.now()): (id: SpeechProviderId, role: SpeechRole) => RoleStats | undefined {
  if (!loading) {
    const path = usagePath();
    loading = readUsage(now - STATS_DAYS * DAY_MS, path).then(
      (rows) => {
        const seen = new Set(rows.map(rowKey));
        cache = [...rows, ...cache.filter((r) => !seen.has(rowKey(r)))].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      },
      (err: Error) => console.error(`speech: automatic order has no usage history (${path}): ${err.message}`),
    );
  }
  const rows = cache;
  return (id, role) => {
    const s = statsOf(rows, id, role, now);
    return s.calls ? s : undefined;
  };
}
