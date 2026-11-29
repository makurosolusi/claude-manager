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
