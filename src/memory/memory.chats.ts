// Search over what was said in the chats, built on the chat search: it only matches all words, so "any word" is asked word by word.

import type { ChatIndex, Found } from "../search/search.index.ts";
import { matched, rarity, tokensOf } from "./memory.words.ts";

/** Newest messages looked at for one word. */
const POOL = 40;

/**
 * For each wording its own list: messages holding every word, as the chat search orders them; when they are fewer than `want`,
 * then messages holding any, rare words counting most.
 */
export function searchChats(index: ChatIndex, wordings: readonly (readonly string[])[], folders: readonly string[], want: number): Found[][] {
  const asked = new Map<string, Found[]>();
  const holding = (word: string): Found[] => {
    const known = asked.get(word) ?? index.find(word, POOL, folders);
    asked.set(word, known);
    return known;
  };
  return wordings.map((words) => {
    const all = index.find(words.join(" "), POOL, folders);
    if (all.length >= want || words.length < 2) return all;
    const pool = new Map(words.flatMap(holding).map((f) => [f.id, f]));
    const scored = [...pool.values()].map((f) => ({
      f,
      score: matched(tokensOf(f.text), words).reduce((sum, w) => sum + rarity(POOL, holding(w).length), 0),
    }));
    const taken = new Set(all.map((f) => f.id));
    return [...all, ...scored.filter((s) => !taken.has(s.f.id)).sort((a, b) => b.score - a.score || b.f.id - a.f.id).map((s) => s.f)];
  });
}
