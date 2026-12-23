// Brings a message found by the search on screen and marks its words for a moment, from outside the chat: by the anchor of the owner's
// message it belongs to, then by the words. Nothing in the chat's own rows is changed.
import { messageAnchor } from "@/components/approval.parts.tsx";
import { marksOf } from "../../search/search.line.ts";

/** A found message: itself, the owner's message it answers (null: none before it), and the words looked for. */
export interface FoundTarget { message: string; near: string | null; words: string }

const NAME = "cm-found";
/** How long the words stay marked. */
export const FOUND_MS = 4000;
const RING = ["ring-2", "ring-ring", "rounded-lg"];
const ROWS = '[data-select-source="chat"] > li';
const wordsIn = (s: string): string[] => s.split(/\s+/).filter(Boolean);

/** The words' places in a row's text; empty unless every one of them is there. */
export function rangesIn(row: Element, words: readonly string[]): Range[] {
  const missing = new Set(words.map((w) => w.toLowerCase()));
  const ranges: Range[] = [];
  const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    for (const w of words) {
      for (const [from, to] of marksOf(n.nodeValue ?? "", [w])) {
        const r = document.createRange();
        r.setStart(n, from);
        r.setEnd(n, to);
        ranges.push(r);
        missing.delete(w.toLowerCase());
      }
    }
  }
  return missing.size ? [] : ranges;
}

/** The row of the message, once the page has it: null means an earlier page may hold it. */
export function foundRow(t: FoundTarget, rows: readonly Element[], words: readonly string[]): { row: Element; ranges: Range[] } | null {
  const at = (id: string) => rows.findIndex((r) => r.id === messageAnchor(id));
  const own = at(t.message);
  if (own >= 0) return { row: rows[own]!, ranges: rangesIn(rows[own]!, words) };
  const near = t.near ? at(t.near) : 0;
  if (near < 0) return null;
  for (const row of rows.slice(t.near ? near + 1 : 0)) {
    const ranges = rangesIn(row, words);
    if (ranges.length) return { row, ranges };
  }
  return t.near ? { row: rows[near]!, ranges: [] } : null; // his question, when the answer is folded away
}

const frames = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
let off: ReturnType<typeof setTimeout> | null = null;

/** Shows the found message and marks its words; false when the page does not have it yet. */
export async function revealFound(t: FoundTarget): Promise<boolean> {
  const words = wordsIn(t.words);
  const got = foundRow(t, [...document.querySelectorAll(ROWS)], words);
  if (!got) return false;
  const target = got.ranges[0]?.startContainer.parentElement ?? got.row;
  // Rows off screen only have a guessed height until they are drawn, so the place is taken again once they are.
  for (let i = 0; i < 3; i++) { target.scrollIntoView({ block: "center" }); await frames(); }
  const lit = typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight === "function";
  if (lit && got.ranges.length) CSS.highlights.set(NAME, new Highlight(...got.ranges));
  else got.row.classList.add(...RING);
  if (off) clearTimeout(off);
  off = setTimeout(() => { if (lit) CSS.highlights.delete(NAME); got.row.classList.remove(...RING); off = null; }, FOUND_MS);
  return true;
}
