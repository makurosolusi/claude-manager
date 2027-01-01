// Lights the sentence being read, and the word heard now, inside the message's own text. The browser paints the ranges (CSS Custom
// Highlight API, reading.css); React's page is never changed. A browser without it gets no tint, only the mark on the message.
import { pageWords, placeWords, rangesOver, rowText } from "./reading.place.ts";
import type { SubtitleLine } from "./subtitle.store.ts";
import { wordAt } from "./subtitle.timing.ts";

const SENTENCE = "cm-voice-sentence";
const WORD = "cm-voice-word";
/** While the sentence is not on the page (an answer still being written), it is looked for again this often. */
const RETRY_MS = 500;

/** Where the sentence before ended, so the same words said twice are found in order. */
let last: { of: string; id: string; start: number; end: number } | null = null;

const paints = () => typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight === "function";
const paint = (name: string, ranges: Range[], priority: number) => {
  if (!paints()) return;
  if (!ranges.length) return void CSS.highlights.delete(name);
  const h = new Highlight(...ranges);
  h.priority = priority;
  CSS.highlights.set(name, h);
};

interface Found { /** From its first word to its last. */ sentence: Range; /** What is tinted of it. */ tint: Range[]; /** For each word of the line its place on the page. */ words: Range[][] }

/** The line in the row's text; null when it is not there for sure. */
function find(row: HTMLElement, line: SubtitleLine): Found | null {
  const text = rowText(row), page = pageWords(text.text);
  const of = `${line.turn ?? ""} ${line.msgId ?? ""}`;
  const start = last?.of !== of ? 0 : last.id === line.id ? last.start : last.end;
  // One word of the line ("well-known", "14:05") may be several on the page.
  const said = line.times.flatMap((t, i) => pageWords(t.word).map((w) => ({ word: w.word, i })));
  const placed = placeWords(page, said.map((w) => w.word), start);
  const at = placed?.filter((p) => p !== null) ?? [];
  if (!placed || !at.length) return null;
  const over = (words: number[]) => rangesOver(text, page[words[0]!]!.from, page[words.at(-1)!]!.to);
  const tint = over(at), first = tint[0], end = tint.at(-1);
  if (!first || !end) return null;
  const sentence = document.createRange();
  sentence.setStart(first.startContainer, first.startOffset);
  sentence.setEnd(end.endContainer, end.endOffset);
  last = { of, id: line.id, start, end: at.at(-1)! + 1 };
  const words = line.times.map((_, i) => {
    const mine = placed.filter((p, k) => p !== null && said[k]!.i === i) as number[];
    return mine.length ? over(mine) : [];
  });
  return { sentence, tint, words };
}

const holds = (f: Found) => f.sentence.startContainer.isConnected && f.sentence.endContainer.isConnected && !f.sentence.collapsed;

/** Lights `line` in `row` until `stop`. `at`: where the sentence is drawn now. `moved` runs when it was found later than at the start. */
export function readAlong(row: HTMLElement, line: SubtitleLine, moved: () => void): { at: () => DOMRect | null; stop: () => void } {
  let found: Found | null = null, lit = -1, raf = 0, retry = 0;
  const look = () => {
    found = find(row, line);
    lit = -1;
    retry = Date.now() + RETRY_MS;
    paint(SENTENCE, found?.tint ?? [], 0);
    paint(WORD, [], 1);
  };
  const step = () => {
    if (!(found && holds(found)) && Date.now() >= retry) { look(); if (found) moved(); }
    const now = line.clock ? wordAt(line.times, line.clock()) : -1;
    if (now !== lit) { lit = now; paint(WORD, found?.words[now] ?? [], 1); }
    raf = requestAnimationFrame(step);
  };
  look();
  raf = requestAnimationFrame(step);
  return {
    at: () => (found && holds(found) ? found.sentence.getBoundingClientRect() : null),
    stop: () => { cancelAnimationFrame(raf); paint(SENTENCE, [], 0); paint(WORD, [], 1); },
  };
}

/** Test hook. */
export function resetLight(): void { last = null; }
