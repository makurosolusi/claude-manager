import type { ReadFail } from "@/lib/workspace.dock.read.ts";
import type { DockCardId } from "@/lib/workspace.layout.ts";

// The Overview's one rule: a card with something to say shows whole, an empty one stays as one closed line. Only the owner takes a card away. Pure, so it is tested without a browser.

/** What a card knows about itself. */
export interface DockFacts {
  /** Something to say or something running: the whole card shows. */
  content: boolean;
  /** That content is always there and none of it is news (the team's faces): the column is still quiet. */
  still?: boolean;
  /** There is nothing this card is about: not even a closed line. */
  absent?: boolean;
  /** Nothing was read yet. */
  loading?: boolean;
  /** Not read on this visit yet: what it says is from before, or nothing. */
  unread?: boolean;
  /** The last read failed; the card keeps what it had. */
  fail?: ReadFail | null;
  /** When it was last read (ms). */
  okAt?: number | null;
}

/** The whole card, one closed line, or nothing. */
export type DockPlace = "card" | "line" | "none";

/** `stays`: false for a card whose empty state is told elsewhere (Needs you has a line of its own). The server being gone is one message for the column, no card's own. */
export function placeOf(f: DockFacts, stays: boolean): DockPlace {
  if (f.absent) return "none";
  if (f.content || (f.fail && !f.fail.offline)) return "card";
  return stays ? "line" : "none";
}

/** A card with news is a full-width block, open; every other one is a tile: a title and one live fact. */
export type Weight = "block" | "tile";
const BLOCKS: readonly DockCardId[] = ["video", "needs", "since", "connection", "machine", "now", "work", "requests"];
/** `still` (they never end the quiet) and yet blocks: he asked for the video and watches it, and the connection's and the machine's numbers are watched too. */
const WATCHED: readonly DockCardId[] = ["video", "connection", "machine"];

/** A card that was a block (`was`) stays one until it is read: only a fresh read may fold it. */
export const weightOf = (id: DockCardId, f: DockFacts, was = false): Weight =>
  (BLOCKS.includes(id) && ((f.unread && was) || (f.content && (!f.still || WATCHED.includes(id)))) ? "block" : "tile");

/** Which cards of a two-column grid take a whole row: the wide ones (blocks, opened tiles) and a tile left alone in its row. */
export function spans(cards: readonly { id: DockCardId; wide: boolean }[]): Set<DockCardId> {
  const full = new Set<DockCardId>();
  let alone: DockCardId | null = null;
  for (const c of cards) {
    if (!c.wide) { alone = alone ? null : c.id; continue; }
    if (alone) full.add(alone);
    alone = null;
    full.add(c.id);
  }
  if (alone) full.add(alone);
  return full;
}

/** What a ticked card does now: a whole card, joining when he looks away, or a line with nothing to say. */
export type WidgetState = "shown" | "soon" | "empty";

/** Nothing is said while a card that has nothing yet is still being read. */
export const widgetState = (whole: boolean, waiting: boolean, loading?: boolean): WidgetState | undefined =>
  whole ? "shown" : waiting ? "soon" : loading ? undefined : "empty";

/**
 * The cards on screen. While `held` (he points at the column or has the focus in it) nothing joins and nothing leaves: `waiting` are
 * the ones that join when he looks away. A card he kept joins at once: he just asked for it. An empty column has nothing to push away.
 */
export function settle(before: readonly DockCardId[], wanted: readonly DockCardId[], kept: readonly DockCardId[], held: boolean): { shown: DockCardId[]; waiting: DockCardId[] } {
  if (!held || !before.length) return { shown: [...wanted], waiting: [] };
  const waiting = wanted.filter((id) => !before.includes(id) && !kept.includes(id));
  return { shown: [...new Set([...before, ...wanted])].filter((id) => !waiting.includes(id)), waiting };
}

/** The server is gone: since when the numbers are old (the oldest good read of the cards that failed, null when none was ever read). Null: it answers. */
export function serverGone(facts: readonly DockFacts[]): { since: number | null } | null {
  const failed = facts.filter((f) => f.fail?.offline);
  if (!failed.length) return null;
  const read = failed.flatMap((f) => (f.okAt ? [f.okAt] : []));
  return { since: read.length ? Math.min(...read) : null };
}
