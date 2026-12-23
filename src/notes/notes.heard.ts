import { textLines } from "./notes.rec.lines.ts";
import { scanRecordings, type RecCache } from "./notes.rec.store.ts";
import type { NoteHeard } from "./notes.types.ts";
import { readSpoken, voiceFiles } from "./notes.voice.ts";

// Search in what was said: the text of recordings and the passages of voice notes, for the owner only. It works on the files in memory
// and never through notes.db, which agents can open. Words match as in the full-text search: each one is the start of a word that was said.

/** Longest piece of a line a hit shows, and how much of it stands before the word that was found. */
export const HEARD_CHARS = 160;
const BEFORE_CHARS = 40;

/** One paragraph; `fold` is what is compared. */
interface Line { n: number; text: string; fold: string }
const cache: RecCache<Line[]> = new Map();

const fold = (s: string): string => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const lineOf = (n: number, text: string): Line => ({ n, text, fold: fold(text) });
const WORD = /[\p{L}\p{N}_]/u;
const wordsOf = (q: string): string[] => [...new Set((q.normalize("NFC").match(/[\p{L}\p{N}_]+/gu) ?? []).map(fold))].filter(Boolean);

/** True when a word of `text` starts with `word` (both folded). */
function hasWord(text: string, word: string): boolean {
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) if (at === 0 || !WORD.test(text[at - 1]!)) return true;
  return false;
}

/** The first line with the most of `words`; null when one of them is in no line. */
function bestLine(lines: readonly Line[], words: readonly string[]): Line | null {
  const found = new Set<string>();
  let best: Line | null = null;
  let most = 0;
  for (const line of lines) {
    const here = words.filter((w) => hasWord(line.fold, w));
    for (const w of here) found.add(w);
    if (here.length > most) [best, most] = [line, here.length];
  }
  return found.size === words.length ? best : null;
}

/** The piece of `line` around its first hit, cut between words, with "…" where something is left out. */
function pieceOf(line: string, words: readonly string[]): string {
  const text = line.replace(/\s+/g, " ").trim();
  let at = 0;
  for (const m of text.matchAll(/[\p{L}\p{N}\p{M}_]+/gu)) {
    const word = fold(m[0]);
    if (words.some((w) => word.startsWith(w))) { at = m.index; break; }
  }
  const start = at <= BEFORE_CHARS ? 0 : text.indexOf(" ", at - BEFORE_CHARS) + 1;
  const limit = start + HEARD_CHARS;
  const space = text.lastIndexOf(" ", limit);
  const end = text.length <= limit ? text.length : space > at ? space : limit;
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

/** Where `q` was said, by note id; of a note with both, its recording. Corrected lines count as they read now. Files that can't be read are logged and skipped. */
export function searchHeard(q: string, log: (line: string) => void): Map<string, NoteHeard> {
  const out = new Map<string, NoteHeard>();
  const words = wordsOf(q);
  if (!words.length) return out;
  const look = (id: string, lines: readonly Line[], where: NoteHeard["in"]) => {
    const line = out.has(id) ? null : bestLine(lines, words);
    if (line) out.set(id, { in: where, n: line.n, text: pieceOf(line.text, words) });
  };
  const recordings = scanRecordings(cache, (rec) => textLines(rec).flatMap((l) => (l.kind === "text" ? [lineOf(l.n, l.text)] : [])), (note, err) => log(`notes: the recording of ${note} is not searched: ${err.message}`));
  for (const [id, lines] of recordings) look(id, lines, "recording");
  for (const { project, id } of voiceFiles(log)) look(id, readSpoken(project, id, log).map((p, i) => lineOf(i + 1, p.text)), "voice");
  return out;
}
