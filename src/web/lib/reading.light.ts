// Lights the sentence being read, and the word heard now, inside the message's own text. The browser paints the ranges (CSS Custom
// Highlight API, reading.css); React's page is never changed. A browser without it gets no tint, only the mark on the message.
import { pageWords, placeWords, rangeOver, rowText } from "./reading.place.ts";
import type { SubtitleLine } from "./subtitle.store.ts";
import { wordAt } from "./subtitle.timing.ts";

const SENTENCE = "cm-voice-sentence";
const WORD = "cm-voice-word";
/** While the sentence is not on the page (an answer still being written), it is looked for again this often. */
const RETRY_MS = 500;

/** Where the sentence before ended, so the same words said twice are found in order. */
let last: { of: string; id: string; start: number; end: number } | null = null;

const paints = () => typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight === "function";
const paint = (name: string, range: Range | null, priority: number) => {
  if (!paints()) return;
  if (!range) return void CSS.highlights.delete(name);
  const h = new Highlight(range);
  h.priority = priority;
  CSS.highlights.set(name, h);
};

interface Found { sentence: Range; /** For each word of the line its place on the page. */ words: (Range | null)[] }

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
  const sentence = rangeOver(text, page[at[0]!]!.from, page[at.at(-1)!]!.to);
  if (!sentence) return null;
  last = { of, id: line.id, start, end: at.at(-1)! + 1 };
  const words = line.times.map((_, i) => {
    const mine = placed.filter((p, k) => p !== null && said[k]!.i === i) as number[];
    return mine.length ? rangeOver(text, page[mine[0]!]!.from, page[mine.at(-1)!]!.to) : null;
  });
  return { sentence, words };
}

const holds = (f: Found) => f.sentence.startContainer.isConnected && f.sentence.endContainer.isConnected && !f.sentence.collapsed;

/** Lights `line` in `row` until `stop`. `at`: where the sentence is drawn now. `moved` runs when it was found later than at the start. */
export function readAlong(row: HTMLElement, line: SubtitleLine, moved: () => void): { at: () => DOMRect | null; stop: () => void } {
  let found: Found | null = null, lit = -1, raf = 0, retry = 0;
  const look = () => {
    found = find(row, line);
    lit = -1;
    retry = Date.now() + RETRY_MS;
    paint(SENTENCE, found?.sentence ?? null, 0);
    paint(WORD, null, 1);
  };
  const step = () => {
    if (!(found && holds(found)) && Date.now() >= retry) { look(); if (found) moved(); }
    const now = line.clock ? wordAt(line.times, line.clock()) : -1;
    if (now !== lit) { lit = now; paint(WORD, found?.words[now] ?? null, 1); }
    raf = requestAnimationFrame(step);
  };
  look();
  raf = requestAnimationFrame(step);
  return {
    at: () => (found && holds(found) ? found.sentence.getBoundingClientRect() : null),
    stop: () => { cancelAnimationFrame(raf); paint(SENTENCE, null, 0); paint(WORD, null, 1); },
  };
}

/** Test hook. */
export function resetLight(): void { last = null; }
