// When each word of a spoken clip is heard (T-848). Providers give no word timestamps, so the clip's length is shared out over its words
// by weight: a word's characters plus a small pause after it, more after a comma and more again after a sentence's end. Pure.

/** Extra weight (in characters) after every word: the gap between words. */
export const WORD_GAP = 1.5;
/** Extra weight after a word ending in , ; : or a dash. */
export const COMMA_PAUSE = 4;
/** Extra weight after a word ending in . ! ? or an ellipsis. */
export const STOP_PAUSE = 7;
/** Speaking rate used when the clip's length is not known (characters per second). */
export const FALLBACK_CHARS_PER_SEC = 14;

export interface WordTime { word: string; start: number; end: number }

export const splitWords = (text: string): string[] => text.split(/\s+/).filter(Boolean);

const pauseAfter = (word: string): number => (/[.!?…]["')\]]*$/.test(word) ? STOP_PAUSE : /[,;:–—-]["')\]]*$/.test(word) ? COMMA_PAUSE : 0);

/** The clip's length in seconds, estimated from its text when the audio does not say. */
export const estimateDuration = (text: string): number => text.trim().length / FALLBACK_CHARS_PER_SEC;

/** Start and end (seconds) of each word in a clip `duration` seconds long; a word's end leaves out the pause after it. */
export function wordTimes(text: string, duration: number): WordTime[] {
  const words = splitWords(text);
  if (!words.length || !(duration > 0)) return [];
  const weights = words.map((w) => ({ say: w.length, rest: WORD_GAP + pauseAfter(w) }));
  const total = weights.reduce((n, w) => n + w.say + w.rest, 0);
  const perUnit = duration / total;
  let at = 0;
  return words.map((word, i) => {
    const w = weights[i]!;
    const start = at;
    at += (w.say + w.rest) * perUnit;
    return { word, start, end: start + w.say * perUnit };
  });
}

/** The word being heard `t` seconds into the clip: the last one started (held through the pause after it); -1 before the first. */
export function wordAt(times: readonly WordTime[], t: number): number {
  if (!times.length || !(t >= 0)) return -1;
  let lo = 0, hi = times.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (times[mid]!.start <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
