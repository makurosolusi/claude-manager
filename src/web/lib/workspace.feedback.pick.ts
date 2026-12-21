import type { InboxRow } from "./feedback.client.ts";

// Pure rules of the composer's `#fb` menu: which reports it offers and the text a pick inserts.

/** Most reports the menu lists. */
export const FB_MAX = 8;
/** Longest title carried into the message, in characters. */
const TITLE_MAX = 80;
/** Status of a report that is finished; every other one is open. */
const DONE = "done";

/** The digits after `#fb` while the box ends with that word (`""` for none); null when the menu should be closed. */
export function fbQuery(text: string): string | null {
  const m = /(^|\s)#fb(\d*)$/.exec(text);
  return m ? m[2]! : null;
}

/** Open reports whose id starts with `q`, this chat's manager first (then newest first), at most FB_MAX. */
export function filterFb(rows: readonly InboxRow[], q: string, managerId?: string | null): InboxRow[] {
  const open = rows.filter((r) => r.status !== DONE && String(r.id).startsWith(q));
  const mine = (r: InboxRow) => (managerId && r.place?.managerId === managerId ? 0 : 1);
  return open.sort((a, b) => mine(a) - mine(b) || b.id - a.id).slice(0, FB_MAX);
}

/** A title is written by other people: one line, no backticks, capped. */
const cleanTitle = (t: string) => t.replace(/[\r\n\t`]+/g, " ").replace(/\s+/g, " ").trim().slice(0, TITLE_MAX);

/** The text a pick puts in the box: self-explaining, carries only the title, never the body. */
export const fbInsert = (r: Pick<InboxRow, "id" | "kind" | "title">): string =>
  `feedback report #${r.id} (${cleanTitle(r.kind)}: ${cleanTitle(r.title)}) — read it with \`claude-manager feedback show ${r.id}\` `;

/** The box's text after a pick: the trailing `#fb…` word is replaced. */
export const withFb = (text: string, r: Pick<InboxRow, "id" | "kind" | "title">): string => text.replace(/#fb\d*$/, () => fbInsert(r));
