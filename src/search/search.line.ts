// The one line of a message a result shows, with the matching words marked. Pure.

/** Longest line of a result. */
export const LINE_MAX = 160;
/** Text kept before the first match when the line is cut. */
const LEAD = 48;

const foldChar = (c: string): string => {
  const f = c.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  return f.length === c.length ? f : c.toLowerCase().length === c.length ? c.toLowerCase() : c;
};
/** Letters without case or accents, one for one, so places in the folded text are places in the text. */
export const fold = (s: string): string => s.replace(/[A-Z]+/g, (x) => x.toLowerCase()).replace(/[\u0080-\u{10FFFF}]/gu, foldChar);
const LETTER = /[\p{L}\p{N}]/u;

/** Where the words start a word of `text`, in order and not overlapping. */
export function marksOf(text: string, words: readonly string[]): [number, number][] {
  const t = fold(text);
  const found: [number, number][] = [];
  for (const w of words.map(fold)) {
    for (let i = t.indexOf(w); i >= 0; i = t.indexOf(w, i + 1)) if (i === 0 || !LETTER.test(t[i - 1]!)) found.push([i, i + w.length]);
  }
  found.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  return found.filter((m, i) => i === 0 || m[0] >= Math.max(...found.slice(0, i).map((x) => x[1])));
}

/** A line of a table as its cells; the line of dashes under the head is nothing. */
const cells = (row: string): string => (/^[\s|:-]+$/.test(row) ? "" : row.split("|").map((c) => c.trim()).filter(Boolean).join(", "));
/** `text` as plain words: Markdown signs and line breaks out. */
const plain = (text: string): string => text.replace(/^[ \t]*\|.*$/gm, cells).replace(/```[^\n]*\n?/g, " ").replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, "$1").replace(/(^|\n)\s*(?:#{1,6}|>|[-*]|\|)\s+/g, "$1").replace(/\*\*|`|~~/g, "").replace(/\s+/g, " ").trim();

/** The part of `text` where the words stand closest to its first full match, at most LINE_MAX characters. */
export function lineOf(text: string, words: readonly string[]): { line: string; marks: [number, number][] } {
  const all = plain(text);
  const marks = marksOf(all, words);
  if (all.length <= LINE_MAX) return { line: all, marks };
  // The window with the most different words wins; the first of equals.
  const kinds = (from: number) => new Set(marks.filter((m) => m[0] >= from && m[1] <= from + LINE_MAX - LEAD).map((m) => fold(all.slice(...m)))).size;
  const best = marks.slice(0, 200).reduce<[number, number]>((b, m) => { const n = kinds(m[0]); return n > b[1] ? [m[0], n] : b; }, [0, 0])[0];
  let from = Math.max(0, best - LEAD);
  if (from > 0) from = Math.max(from, all.indexOf(" ", from) + 1 <= best ? all.indexOf(" ", from) + 1 : from);
  let to = Math.min(all.length, from + LINE_MAX);
  if (to < all.length && all.lastIndexOf(" ", to) > best) to = Math.max(all.lastIndexOf(" ", to), from + 1);
  const line = `${from > 0 ? "…" : ""}${all.slice(from, to)}${to < all.length ? "…" : ""}`;
  return { line, marks: marksOf(line, words) };
}

/** The last sentence of a message, at most LINE_MAX characters. */
export function lastSentence(text: string): string {
  const said = plain(text.trim().split(/\n\s*\n/).at(-1) ?? "");
  const last = said.match(/[^.!?]+(?:[.!?]+(?!\s)[^.!?]*)*[.!?]*\s*$/)?.[0]?.trim() || said;
  return last.length > LINE_MAX ? `${last.slice(0, LINE_MAX - 1).trimEnd()}…` : last;
}
