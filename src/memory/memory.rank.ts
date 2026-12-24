// One ranking out of many lists (reciprocal rank fusion): an item counts more the higher and the more often it is listed.

export const HIT_SOURCES = ["owner", "decision", "note", "task", "chat", "document"] as const;
/** `owner` = words the owner wrote. The order is also who wins a tie. */
export type HitSource = (typeof HIT_SOURCES)[number];

export interface Hit {
  source: HitSource;
  /** At most 400 characters around the match, secrets masked. */
  text: string;
  title?: string;
  /** ISO time it was written. */
  at: string;
  /** Note id, task id, `<session>/<message>`, or a document's path inside the project. */
  ref: string;
  /** The allowed project it belongs to; "" for a note of all projects. */
  project: string;
  link?: string;
  until?: string;
  replacedBy?: string;
}

export interface Candidate {
  /** The same item in two lists has the same key. */
  key: string;
  source: HitSource;
  /** Replaced or expired. */
  stale: boolean;
  at: number;
  /** How much of this list's wording the item holds, 0-1 (see `held`): it counts that much for the list. */
  held: number;
  /** The result, built only for the few that are returned. */
  hit(): Hit;
}

const K = 60;

/** The best `limit` items of the lists, each once; every stale one comes after all current ones. */
export function fuse(lists: readonly (readonly Candidate[])[], limit: number): Candidate[] {
  const found = new Map<string, { item: Candidate; score: number }>();
  for (const list of lists) {
    const seen = new Set<string>();
    for (const item of list) {
      if (seen.has(item.key)) continue; // a document's further pieces
      seen.add(item.key);
      const at = found.get(item.key) ?? { item, score: 0 };
      // Without the weight, an item sharing one common word with many wordings would pass the one that answers a single wording.
      at.score += item.held / (K + seen.size);
      found.set(item.key, at);
    }
  }
  const order = (s: HitSource) => HIT_SOURCES.indexOf(s);
  return [...found.values()]
    .sort((a, b) => Number(a.item.stale) - Number(b.item.stale) || b.score - a.score || order(a.item.source) - order(b.item.source) || b.item.at - a.item.at)
    .slice(0, limit)
    .map((f) => f.item);
}
