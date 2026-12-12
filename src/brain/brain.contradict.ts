// Contradictions between notes of one section. Pure and node-free.
import { hardWords, jaccard, nearDuplicate, words } from "./brain.score.ts";

/** Word overlap at or above this, with different numbers or negations, reads as two notes disagreeing. */
export const CONTRADICT_OVERLAP = 0.6;

export interface Candidate {
  id: string;
  text: string;
  section?: string;
}

/** Pairs of ids in the same section that say nearly the same thing with different hard words ("port 3000" vs "port 4000"). */
export function contradictions(items: readonly Candidate[]): [string, string][] {
  const out: [string, string][] = [];
  const sets = items.map((i) => words(i.text));
  items.forEach((a, x) => {
    for (let y = x + 1; y < items.length; y++) {
      const b = items[y]!;
      if (a.section !== b.section || hardWords(a.text) === hardWords(b.text) || nearDuplicate(a.text, b.text)) continue;
      if (jaccard(sets[x]!, sets[y]!) >= CONTRADICT_OVERLAP) out.push([a.id, b.id]);
    }
  });
  return out;
}
