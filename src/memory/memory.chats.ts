// Search over what was said in the chats. Every message of the allowed folders that holds any word of a wording is scored, however
// old: first by how rare its words are (ids only), then the best ones again with their texts, long ones counting less.

import type { ChatIndex, Found } from "../search/search.index.ts";
import { lengthWeight, matched, rarity, stem, tokensOf } from "./memory.words.ts";

/** Messages of one wording whose texts are read and scored exactly. */
const CANDIDATES = 300;
/** Messages of one wording handed to the fusion, at least. */
const LIST = 40;

/** The ids of all lists in groups of equal score, best group first, newest first inside one. Each list is oldest first. */
function byScore(lists: readonly { ids: Float64Array; weight: number }[]): number[][] {
  const next = lists.map((l) => l.ids.length - 1);
  const groups = new Map<number, number[]>();
  for (;;) {
    let id = -1;
    for (let i = 0; i < lists.length; i++) if (next[i]! >= 0 && lists[i]!.ids[next[i]!]! > id) id = lists[i]!.ids[next[i]!]!;
    if (id < 0) break;
    let score = 0;
    for (let i = 0; i < lists.length; i++) {
      if (next[i]! < 0 || lists[i]!.ids[next[i]!] !== id) continue;
      score += lists[i]!.weight;
      next[i]!--;
    }
    const group = groups.get(score);
    if (group) group.push(id);
    else groups.set(score, [id]);
  }
  return [...groups].sort((a, b) => b[0] - a[0]).map(([, ids]) => ids);
}

/** For each wording its own list, best first. With `role`, only what that side said, narrowed before the best ones are picked. */
export function searchChats(index: ChatIndex, wordings: readonly (readonly string[])[], folders: readonly string[], want: number, role?: Found["role"]): Found[][] {
  const total = index.count(folders);
  const spoken = role && index.saidBy(role);
  const asked = new Map<string, Float64Array>();
  const holding = (word: string): Float64Array => {
    const root = stem(word);
    const ids = asked.get(word) ?? index.holding(root !== word && root.length >= 4 ? [word, root] : [word], folders);
    asked.set(word, ids);
    return ids;
  };
  const messages = new Map<number, Found>();
  const read = (ids: readonly number[]): Found[] => {
    for (const f of index.read(ids.filter((id) => !messages.has(id)), folders)) messages.set(f.id, f);
    return ids.flatMap((id) => messages.get(id) ?? []);
  };
  const cut = new Map<number, string[]>();
  const tokens = (f: Found): string[] => {
    const known = cut.get(f.id) ?? tokensOf(f.text);
    cut.set(f.id, known);
    return known;
  };
  return wordings.map((words) => {
    const lists = words.map((w) => ({ word: w, ids: holding(w) })).map((l) => ({ ...l, weight: rarity(total, l.ids.length) }));
    const weights = new Map(lists.map((l) => [l.word, l.weight]));
    const best: number[] = [];
    for (const group of byScore(lists)) {
      for (const id of group) if (best.length < CANDIDATES && (!spoken || spoken.has(id))) best.push(id);
      if (best.length >= CANDIDATES) break;
    }
    const picked = read(best);
    const average = picked.reduce((sum, f) => sum + tokens(f).length, 0) / picked.length;
    return picked
      .map((f) => ({ f, score: matched(tokens(f), words).reduce((sum, w) => sum + weights.get(w)!, 0) * lengthWeight(tokens(f).length, average) }))
      .sort((a, b) => b.score - a.score || b.f.id - a.f.id)
      .slice(0, Math.max(LIST, want))
      .map((s) => s.f);
  });
}
