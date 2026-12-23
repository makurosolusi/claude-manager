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
/** A note whose ref changed ranks this much lower; relevance to the current task adds up to REL_WEIGHT. */
export const STALE_PENALTY = 3;
export const REL_WEIGHT = 4;
/** Puts a fragment below every whole note: more than the use, recency and relevance weights can add up to. */
const FRAGMENT_PENALTY = 1000;
const FRAGMENT_START = /^["'“”‘’«»„>*•·–—-]/;
/** Pinned notes may overrun a layer's budget by this many chars; beyond it they go to the archive line (global injects at most ~2000). */
export const PINNED_OVERFLOW_MAX = 1000;
/** ponytail: Jaccard overlap of word sets at or above this counts as the same note. */
export const DUP_OVERLAP = 0.8;

const days = (iso: string | undefined, now: number) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? Infinity : Math.max(0, (now - t) / DAY_MS);
};
const decay = (d: number, half: number) => (d === Infinity ? 0 : Math.pow(0.5, d / half));

/** A note that is only a part of something: a piece of a split note, or text that opens with a quote or bullet mark. */
const isFragment = (i: MemoryItem) => i.part === true || FRAGMENT_START.test(i.text);

/** Higher is more relevant; pinned is Infinity, a fragment comes after every whole note. Uses count, recency of last use (or creation) and age all add. */
export function scoreOf(i: MemoryItem, now: number): number {
  if (i.pinned) return Infinity;
  const base = USE_WEIGHT * Math.log2(1 + i.uses) + RECENT_WEIGHT * decay(days(i.lastUsedAt ?? i.createdAt, now), RECENT_HALF_DAYS) + AGE_WEIGHT * decay(days(i.createdAt, now), AGE_HALF_DAYS);
  return base + REL_WEIGHT * (i.rel ?? 0) - (i.stale ? STALE_PENALTY : 0) - (isFragment(i) ? FRAGMENT_PENALTY : 0);
}

export const isStale = (i: MemoryItem, now: number) => !i.pinned && Math.min(days(i.lastUsedAt ?? i.createdAt, now), days(i.repeatedAt, now)) > ARCHIVE_AFTER_DAYS;

export const normalizeText = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
export const words = (t: string) => new Set(normalizeText(t).split(" ").filter(Boolean));

/** Words that change what a note says: two texts that differ in one are two notes. */
const HARD_WORD = /\d|^(?:no|not|never|don|without|jangan|tidak|bukan)$/;
export const hardWords = (t: string) => normalizeText(t).split(" ").filter((w) => HARD_WORD.test(w)).join(" ");

/** Overlap of two word sets, 0-1. */
export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (!a.size || !b.size) return 0;
  let both = 0;
  for (const w of a) if (b.has(w)) both++;
  return both / (a.size + b.size - both);
}

/** Same text after normalizing, or word sets overlapping at least DUP_OVERLAP with the same numbers and negations. */
export function nearDuplicate(a: string, b: string): boolean {
  if (normalizeText(a) === normalizeText(b)) return true;
  if (hardWords(a) !== hardWords(b)) return false;
  return jaccard(words(a), words(b)) >= DUP_OVERLAP;
}

/** Numeric id order (`g2` < `g10`), the stable tie-break and output order. */
export const byId = (a: MemoryItem, b: MemoryItem) => Number(a.id.slice(1)) - Number(b.id.slice(1)) || a.id.localeCompare(b.id);

/**
 * The core notes that fit `budget` chars (each costs `cost(item)`): every pinned note (up to the overflow cap), then by score; stale notes never.
 * Returned in a stable order (pinned, then id) so the injected prefix stays cache friendly; `archived` = left out.
 */
export function selectCore(items: MemoryItem[], budget: number, cost: (i: MemoryItem) => number, now: number): { core: MemoryItem[]; archived: number } {
  const ranked = items.filter((i) => !isStale(i, now)).sort((a, b) => scoreOf(b, now) - scoreOf(a, now) || byId(a, b));
  const core: MemoryItem[] = [];
  let used = 0;
  for (const i of ranked) {
    const c = cost(i);
    if (used + c > budget + (i.pinned ? PINNED_OVERFLOW_MAX : 0)) continue; // pinned notes may pass the budget, but only up to the overflow cap
    core.push(i);
    used += c;
  }
  core.sort((a, b) => Number(b.pinned) - Number(a.pinned) || byId(a, b));
  return { core, archived: items.length - core.length };
}
