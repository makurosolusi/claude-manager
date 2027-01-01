// Where a spoken sentence stands in the message it reads. The voice says a cleaned form of the text (addresses, code and ids left out,
// tables read row by row), so words are matched in order with small gaps on both sides. Not sure means null: no tint beats a wrong one.

/** A word of a text and where it stands in it. */
export interface PageWord { word: string; from: number; to: number }
/** The sentence's words on the page: for each of its words the page word's number, or null where the page says it differently. */
export type Placed = (number | null)[];

/** Page words that may be left out of the speech between two spoken ones, and spoken words that are not on the page. */
const PAGE_GAP = 12;
const SPOKEN_GAP = 4;
/** A gap longer than this counts only when the word after it matches too. */
const SURE_GAP = 1;
/** The share of its words a sentence must have on the page; a second look from the message's start asks for more. */
const ENOUGH = 0.6;
const NEARLY_ALL = 0.9;
/** A sentence this short is looked for word by word, and only close to the last place. */
const SHORT_WORDS = 2;
const SHORT_REACH = 40;

/** The words of a text, without signs and case. */
export const pageWords = (text: string): PageWord[] =>
  [...text.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({ word: m[0].toLowerCase(), from: m.index, to: m.index + m[0].length }));

/** The next pair of equal words from (`p`, `c`) on, the nearest one first. */
function nextPair(page: readonly PageWord[], said: readonly string[], p: number, c: number): [number, number] | null {
  for (let gap = 0; gap <= PAGE_GAP + SPOKEN_GAP; gap++) {
    for (let skip = 0; skip <= Math.min(gap, SPOKEN_GAP); skip++) {
      const at = p + gap - skip, word = c + skip;
      if (gap - skip > PAGE_GAP || word >= said.length || page[at]?.word !== said[word]) continue;
      if (gap <= SURE_GAP || word === said.length - 1 || page[at + 1]?.word === said[word + 1]) return [at, word];
    }
  }
  return null;
}

/** The sentence laid over the page from word `start` on. */
function layFrom(page: readonly PageWord[], said: readonly string[], start: number, first: number): { placed: Placed; hits: number } {
  const placed: Placed = said.map(() => null);
  let hits = 0;
  for (let pair: [number, number] | null = [start, first]; pair; pair = nextPair(page, said, pair[0] + 1, pair[1] + 1)) {
    placed[pair[1]] = pair[0];
    hits++;
  }
  return { placed, hits };
}

function look(page: readonly PageWord[], said: readonly string[], from: number, to: number, enough: number): Placed | null {
  let best: { placed: Placed; hits: number } | null = null;
  for (let i = from; i < to; i++) {
    const first = said.slice(0, SPOKEN_GAP + 1).indexOf(page[i]!.word);
    if (first < 0) continue;
    const got = layFrom(page, said, i, first);
    if (got.hits > (best?.hits ?? 0)) best = got;
    if (got.hits === said.length) break;
  }
  return best && best.hits >= said.length * enough ? best.placed : null;
}

/** Where `said` stands on the page, from word `start` (the end of the sentence before) on; null when that is not sure. */
export function placeWords(page: readonly PageWord[], said: readonly string[], start = 0): Placed | null {
  if (!said.length) return null;
  if (said.length <= SHORT_WORDS) return look(page, said, start, Math.min(page.length, start + SHORT_REACH), 1);
  return look(page, said, start, page.length, ENOUGH) ?? (start > 0 ? look(page, said, 0, start, NEARLY_ALL) : null);
}

const TEXT = 3, ELEMENT = 1;
/** Not part of what is read: the strip itself, words for a screen reader, code blocks and buttons. */
const SKIP = "[data-reading], .sr-only, pre, button, svg";
/** Elements inside a line; any other one ends a word. */
const INLINE = new Set(["A", "ABBR", "B", "CODE", "DEL", "EM", "I", "MARK", "S", "SPAN", "STRONG", "SUB", "SUP", "U"]);

/** The text drawn in a row with the nodes it comes from. */
export interface RowText { text: string; nodes: { node: Node; from: number }[] }
export function rowText(row: Node): RowText {
  const out: RowText = { text: "", nodes: [] };
  const walk = (n: Node) => {
    if (n.nodeType === TEXT) {
      out.nodes.push({ node: n, from: out.text.length });
      out.text += n.nodeValue ?? "";
    } else if (n.nodeType === ELEMENT && !(n as Element).matches(SKIP)) {
      const block = !INLINE.has((n as Element).tagName);
      if (block) out.text += " ";
      n.childNodes.forEach(walk);
      if (block) out.text += " ";
    }
  };
  row.childNodes.forEach(walk);
  return out;
}

/** The range over `from`..`to` of a row's text. */
export function rangeOver(t: RowText, from: number, to: number): Range | null {
  const at = (pos: number) => t.nodes.findLast((n) => n.from <= pos);
  const a = at(from), b = at(to - 1);
  if (!a || !b) return null;
  const r = document.createRange();
  r.setStart(a.node, from - a.from);
  r.setEnd(b.node, to - b.from);
  return r;
}
