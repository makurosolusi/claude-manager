// Brings a message found by the search on screen and marks its words for a moment, from outside the chat: by the anchor of the owner's
// message it belongs to, then by the words. Nothing in the chat's own rows is changed.
import { messageAnchor } from "@/components/approval.parts.tsx";
import { marksOf } from "../../search/search.line.ts";
import { previewWords } from "./chat.reply.ts";

/** A found message: itself, the owner's message it answers (null: none before it), and the words looked for. */
export interface FoundTarget { message: string; near: string | null; words: string }

const NAME = "cm-found";
/** How long the words stay marked. */
export const FOUND_MS = 4000;
const RING = ["ring-2", "ring-ring", "rounded-lg"];
export const ROWS = '[data-select-source="chat"] > li';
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
export const revealFound = (t: FoundTarget): Promise<boolean> => show(foundRow(t, [...document.querySelectorAll(ROWS)], wordsIn(t.words)));

/** What a question quoted: the message it was asked in, and a line of the quote. */
export interface QuoteTarget { asked: string; words: string }

/** Where `find` stands in the texts put one after another, blanks aside (a quote breaks its lines elsewhere): the first and last piece and place; null when absent. */
export function spanOf(texts: readonly string[], find: string): { from: [number, number]; to: [number, number] } | null {
  const at: [number, number][] = [];
  let all = "";
  texts.forEach((s, i) => { for (let k = 0; k < s.length; k++) if (/\S/.test(s[k]!)) { all += s[k]; at.push([i, k]); } });
  const want = find.replace(/\s+/g, "");
  const start = want ? all.indexOf(want) : -1;
  return start < 0 ? null : { from: at[start]!, to: at[start + want.length - 1]! };
}

/** Where the quoted words stand in a row; null when they are not in it. */
function rangeIn(row: Element, find: string): Range | null {
  const nodes: Node[] = [];
  const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) nodes.push(n);
  const span = spanOf(nodes.map((n) => n.nodeValue ?? ""), find);
  if (!span) return null;
  const r = document.createRange();
  r.setStart(nodes[span.from[0]]!, span.from[1]);
  r.setEnd(nodes[span.to[0]]!, span.to[1] + 1);
  return r;
}

/** The quoted words in the nearest row above the question; null when the page does not have them (yet). */
function quoteRow(t: QuoteTarget, rows: readonly Element[]): { row: Element; ranges: Range[] } | null {
  const own = rows.findIndex((r) => r.id === messageAnchor(t.asked));
  for (const row of rows.slice(0, Math.max(own, 0)).reverse()) {
    const r = rangeIn(row, t.words);
    if (r) return { row, ranges: [r] };
  }
  return null;
}

/** A message replied to: its exact id (`id` or `mid`), and what was quoted of it. `task`: he replied to the part about that task. */
export interface ReplyTarget { id: string; words: string; task?: number }

/** The quoted lines a row holds, and how many characters of the quote that is. The quote is markdown: it is looked for as drawn, else as written (code). */
function quotedIn(row: Element, quote: string): { row: Element; ranges: Range[]; size: number } {
  const ranges: Range[] = [];
  let size = 0;
  for (const line of quote.replace(/…$/, "").split("\n")) {
    for (const find of [previewWords(line), line.trim()]) {
      const r = find && rangeIn(row, find);
      if (!r) continue;
      ranges.push(r);
      size += find.length;
      break;
    }
  }
  return { row, ranges, size };
}

/**
 * The row of exactly that message, never a guess by words; among rows sharing a `mid`, the one holding most of the quote, else the
 * first. A reply to one task's part goes to that part: two parts can say the same words.
 */
function replyRow(t: ReplyTarget, rows: readonly Element[]): { row: Element; ranges: Range[] } | null {
  const own = rows.filter((r) => r.id === messageAnchor(t.id) || r.getAttribute("data-mid") === t.id);
  const parts = t.task === undefined ? [] : own.flatMap((r) => [...r.querySelectorAll(`[data-topic="${t.task}"], [data-note-topic="${t.task}"]`)]);
  return (parts.length ? parts : own).map((r) => quotedIn(r, t.words)).sort((a, b) => b.size - a.size)[0] ?? null;
}

/** Puts the keyboard where the jump landed, without scrolling again; never out of a box he is writing in. */
export function focusRow(row: Element): void {
  const held = document.activeElement as (Element & { isContentEditable?: boolean }) | null;
  if (held && (held.tagName === "INPUT" || held.tagName === "TEXTAREA" || held.isContentEditable)) return;
  const el = row as HTMLElement;
  el.tabIndex = -1;
  el.focus({ preventScroll: true });
}

export async function revealReply(t: ReplyTarget): Promise<boolean> {
  const got = replyRow(t, [...document.querySelectorAll(ROWS)]);
  if (!(await show(got))) return false;
  focusRow(got!.row);
  return true;
}
export const revealQuote = (t: QuoteTarget): Promise<boolean> => show(quoteRow(t, [...document.querySelectorAll(ROWS)]));

/** Brings the row on screen and marks the ranges in it for a moment; false without a row. */
async function show(got: { row: Element; ranges: Range[] } | null): Promise<boolean> {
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
