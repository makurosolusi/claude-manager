// Relevance score, near-duplicate test and budget selection for brain notes. Pure and node-free.
import type { MemoryItem } from "./brain.memory.types.ts";

const DAY_MS = 86_400_000;
// ponytail: hand-picked weights; tune from real `uses` data once there is some.
const USE_WEIGHT = 2;
const RECENT_WEIGHT = 3;
const RECENT_HALF_DAYS = 30;
const AGE_WEIGHT = 1;
const AGE_HALF_DAYS = 90;
/** ponytail: an unpinned note untouched this long goes to the archive even when the budget has room. */
export const ARCHIVE_AFTER_DAYS = 120;
/** ponytail: Jaccard overlap of word sets at or above this counts as the same note. */
export const DUP_OVERLAP = 0.8;

const days = (iso: string | undefined, now: number) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? Infinity : Math.max(0, (now - t) / DAY_MS);
};
const decay = (d: number, half: number) => (d === Infinity ? 0 : Math.pow(0.5, d / half));

/** Higher is more relevant; pinned is Infinity. Uses count, recency of last use (or creation) and age all add. */
export function scoreOf(i: MemoryItem, now: number): number {
  if (i.pinned) return Infinity;
  return USE_WEIGHT * Math.log2(1 + i.uses) + RECENT_WEIGHT * decay(days(i.lastUsedAt ?? i.createdAt, now), RECENT_HALF_DAYS) + AGE_WEIGHT * decay(days(i.createdAt, now), AGE_HALF_DAYS);
}

export const isStale = (i: MemoryItem, now: number) => !i.pinned && days(i.lastUsedAt ?? i.createdAt, now) > ARCHIVE_AFTER_DAYS;

export const normalizeText = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const words = (t: string) => new Set(normalizeText(t).split(" ").filter(Boolean));

/** Same text after normalizing, or word sets overlapping at least DUP_OVERLAP. */
export function nearDuplicate(a: string, b: string): boolean {
  if (normalizeText(a) === normalizeText(b)) return true;
  const wa = words(a);
  const wb = words(b);
  if (!wa.size || !wb.size) return false;
  let both = 0;
  for (const w of wa) if (wb.has(w)) both++;
  return both / (wa.size + wb.size - both) >= DUP_OVERLAP;
}

/** Numeric id order (`g2` < `g10`), the stable tie-break and output order. */
export const byId = (a: MemoryItem, b: MemoryItem) => Number(a.id.slice(1)) - Number(b.id.slice(1)) || a.id.localeCompare(b.id);

/**
 * The core notes that fit `budget` chars (each costs `cost(item)`): every pinned note, then by score; stale notes never.
 * Returned in a stable order (pinned, then id) so the injected prefix stays cache friendly; `archived` = left out.
 */
export function selectCore(items: MemoryItem[], budget: number, cost: (i: MemoryItem) => number, now: number): { core: MemoryItem[]; archived: number } {
  const ranked = items.filter((i) => !isStale(i, now)).sort((a, b) => scoreOf(b, now) - scoreOf(a, now) || byId(a, b));
  const core: MemoryItem[] = [];
  let used = 0;
  for (const i of ranked) {
    const c = cost(i);
    if (!i.pinned && used + c > budget) continue; // pinned notes never drop, even past the budget
    core.push(i);
    used += c;
  }
  core.sort((a, b) => Number(b.pinned) - Number(a.pinned) || byId(a, b));
  return { core, archived: items.length - core.length };
}
