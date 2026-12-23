import type { ReadFail } from "@/lib/workspace.dock.read.ts";
import type { DockCardId } from "@/lib/workspace.layout.ts";

// The Overview's one rule: a card shows only when it has something to say (People always has: who can be reached). Pure, so it is tested without a browser.

/** What a card knows about itself. */
export interface DockFacts {
  /** Something to say or something running: the whole card shows. */
  content: boolean;
  /** That content is always there and none of it is news (the team's faces): the column is still quiet. */
  still?: boolean;
  /** Nothing to act on, but worth one closed line ("Next: 18:00, news summary"). */
  line?: string;
  /** Nothing was read yet. */
  loading?: boolean;
  /** The last read failed; the card keeps what it had. */
  fail?: ReadFail | null;
  /** When it was last read (ms). */
  okAt?: number | null;
}

/** The whole card, one closed line, or nothing. */
export type DockPlace = "card" | "line" | "none";

/** `kept`: the owner turned the card on or placed it, so it never disappears. The server being gone is one message for the column, no card's own. */
export function placeOf(f: DockFacts, kept: boolean): DockPlace {
  if (f.content || (f.fail && !f.fail.offline)) return "card";
  return kept || f.line ? "line" : "none";
}

/** What a ticked card does now: on screen, joining when he looks away, or hidden with nothing to say. */
export type WidgetState = "shown" | "soon" | "empty";

/** Nothing is said while a card that is not on screen is still being read. */
export const widgetState = (drawn: boolean, waiting: boolean, loading?: boolean): WidgetState | undefined =>
  drawn ? "shown" : waiting ? "soon" : loading ? undefined : "empty";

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
