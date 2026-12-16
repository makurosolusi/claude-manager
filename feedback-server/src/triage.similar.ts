import type { Database } from "bun:sqlite";
import { SIMILAR_CANDIDATES, SIMILAR_THRESHOLD, SIMILAR_WORD_CAP } from "./config.ts";

/** Characters of a body that take part in the comparison (the word cap bounds it further). */
const BODY_PREFIX = 1000;

/** The lowercase word set of a text, cut to SIMILAR_WORD_CAP distinct words so the comparison cost is bounded. */
export function wordSet(text: string): Set<string> {
  const set = new Set<string>();
  for (const w of text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []) {
    set.add(w);
    if (set.size >= SIMILAR_WORD_CAP) break;
  }
  return set;
}

/** Jaccard similarity of two sets: size of the intersection over the size of the union (two empty sets are not similar). */
export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (!a.size || !b.size) return 0;
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  let both = 0;
  for (const w of small) if (big.has(w)) both++;
  return both / (a.size + b.size - both);
}

export interface Similar { id: number; groupId: number | null; score: number }

/**
 * The open item of `project` most like the text (score at or above SIMILAR_THRESHOLD), or null. One query fetches at most
 * SIMILAR_CANDIDATES open items; the newest win a tie. `exceptId` leaves the new item itself out.
 */
export function findSimilar(db: Database, project: string, title: string, body: string, exceptId = 0): Similar | null {
  const mine = wordSet(`${title} ${body.slice(0, BODY_PREFIX)}`);
  if (!mine.size) return null;
  const rows = db.query(`SELECT id, group_id, title, substr(body, 1, ${BODY_PREFIX}) AS body FROM feedback
    WHERE project = ? AND status IN ('new','claimed') AND id <> ? ORDER BY id DESC LIMIT ?`).all(project, exceptId, SIMILAR_CANDIDATES) as { id: number; group_id: number | null; title: string; body: string }[];
  let best: Similar | null = null;
  for (const r of rows) {
    const score = jaccard(mine, wordSet(`${r.title} ${r.body}`));
    if (score >= SIMILAR_THRESHOLD && (!best || score > best.score)) best = { id: r.id, groupId: r.group_id, score };
  }
  return best;
}
