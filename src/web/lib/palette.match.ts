/** Subsequence score, -1 = no match; consecutive and word-start hits score higher. */
export function fuzzyScore(query: string, text: string): number {
  const t = text.toLowerCase();
  let score = 0, from = 0, prev = -2;
  for (const ch of query.toLowerCase().replace(/\s+/g, "")) {
    const i = t.indexOf(ch, from);
    if (i < 0) return -1;
    score += i === prev + 1 ? 3 : i === 0 || /[\s/_.-]/.test(t[i - 1]!) ? 2 : 1;
    prev = i; from = i + 1;
  }
  return score - t.length / 100;
}

/** Edits a typed word may hold and still count: none under 4 letters, 1 for 4 to 6, 2 for longer. */
export const typoBudget = (n: number): number => (n < 4 ? 0 : n <= 6 ? 1 : 2);

/** Levenshtein distance from `a` to `b`, stopping at `max + 1` once it is over `max`. */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (Math.min(...row) > max) return max + 1;
    prev = row;
  }
  return Math.min(prev[b.length]!, max + 1);
}

/** Lower-case words of a text, split on anything that is not a letter or digit. */
export const wordsOf = (text: string): string[] => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** How every word of `q` hits `words`: 2 = each starts a word, 1 = some only within a typo (see typoBudget), -1 = a word missed. */
export function wordHit(q: string, words: readonly string[]): number {
  const typed = wordsOf(q);
  if (!typed.length) return -1;
  let hit = 2;
  for (const w of typed) {
    if (words.some((x) => x.startsWith(w))) continue;
    const max = typoBudget(w.length);
    if (!max || !words.some((x) => editDistance(w, x, max) <= max)) return -1;
    hit = 1;
  }
  return hit;
}
