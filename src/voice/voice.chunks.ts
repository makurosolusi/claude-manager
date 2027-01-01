// Cuts a streamed reply into speakable chunks, one sentence or a few merged, as the text arrives (T-802). Pure: no clock,
// no model. Fenced code is dropped, a table is read row by row; text is cut only at sentence ends, newlines, the first
// chunk's clause mark (T-827; the second chunk's only in a long sentence, T-2727), or (when a sentence runs past `max`) at
// a comma or space, so a word, and with it a secret, is never split.
import { maskText } from "../claude/secret.mask.ts";

export interface ChunkOptions {
  /** The first chunk goes out as soon as it has this many characters at a sentence end, so speech starts early. */
  firstMin?: number;
  /** The first chunk may also end at a comma, semicolon or colon once it has this many characters (a sentence end that comes first still wins). */
  firstClauseMin?: number;
  /** The second chunk goes out from this many characters, at a sentence end, or at a clause mark inside a long sentence. */
  secondMin?: number;
  /** The second chunk may end at a clause mark only once the open sentence has this many characters. */
  longSentence?: number;
  /** Later chunks merge sentences until they reach this many characters. */
  min?: number;
  /** No chunk is longer than this. */
  max?: number;
}
export interface Chunker {
  /** Feeds the next piece of the reply; returns the chunks that are complete now. */
  push(delta: string): string[];
  /** The reply is over: returns what is left. The chunker can be reused afterwards. */
  flush(): string[];
}

export const CHUNK_FIRST_MIN = 12;
export const CHUNK_FIRST_CLAUSE_MIN = 24;
export const CHUNK_SECOND_MIN = 40;
export const CHUNK_LONG_SENTENCE = 110;
export const CHUNK_MIN = 80;
export const CHUNK_MAX = 260;

/** Words whose full stop does not end a sentence. */
const ABBREVIATIONS: ReadonlySet<string> = new Set(["dll", "dsb", "dst", "dkk", "yg", "tsb", "hlm", "no", "vs", "etc", "dr", "mr", "mrs", "ms", "mis", "spt", "sbb", "dg", "pt", "cv", "jl"]);
/** Sentence end marks (and closing quotes or brackets), followed by white space. */
const END_RE = /[.!?…]+["'”’)\]]*(?=\s)/g;
/** A clause end inside a sentence, followed by white space (so "1,5" or "https://" is never cut). */
const CLAUSE_RE = /[,;:](?=\s)/g;

/** Where the sentence that ends at `end` starts matters for abbreviations: the word right before the mark. */
function isAbbreviation(text: string, markAt: number): boolean {
  const word = /([\p{L}.]+)$/u.exec(text.slice(0, markAt))?.[1]?.toLowerCase().replace(/^\.+/, "");
  return word !== undefined && ABBREVIATIONS.has(word);
}

/** The text up to the last complete sentence end of `text` (its sentences), and the rest. */
function sentencesOf(text: string): { done: string[]; rest: string } {
  const done: string[] = [];
  let from = 0;
  for (const m of text.matchAll(END_RE)) {
    const end = m.index + m[0].length;
    if (m[0] === "." && isAbbreviation(text, m.index)) continue;
    done.push(text.slice(from, end).trim());
    from = end;
  }
  return { done: done.filter(Boolean), rest: text.slice(from) };
}

/** Cuts `text` that is longer than `max` at the last comma or space before it (at `max` when it has neither). */
function hardCut(text: string, max: number): { head: string; tail: string } {
  const window = text.slice(0, max + 1);
  const comma = window.lastIndexOf(",");
  const space = window.lastIndexOf(" ");
  const at = comma > max / 3 ? comma + 1 : space > 0 ? space : max;
  return { head: text.slice(0, at).trim(), tail: text.slice(at).trim() };
}

const LIST_MARK_RE = /^[-*+]\s+/;
const HEADING_RE = /^#{1,6}\s+/;
/** A line shorter than this without an end mark is a sentence of its own. */
const SHORT_LINE = 60;

/** A heading, a list item, a bold line or a short line that ends with no mark: read without a full stop it would run on. */
function needsStop(line: string): boolean {
  const t = line.trim();
  const words = t.replace(/[*_`"'”’)\]]+$/, "");
  if (!/[\p{L}\p{N}]/u.test(words) || /[.!?…,;:\-–—]$/.test(words)) return false;
  return /^(?:#|[-*+]\s|\d{1,3}[.)]\s)/.test(t) || /^(\*\*|__).+\1$/.test(t) || t.length < SHORT_LINE;
}

const SEPARATOR_RE = /^\|[\s:|-]*-[\s:|-]*$/;
const cellsOf = (row: string): string[] => row.replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim());

/** A table row as a sentence: "first: second." or, from three columns on, "first: header two, header three." */
function rowText(cells: string[], head: string[] | null): string {
  let text: string;
  if (!head) text = cells.filter(Boolean).join(", ");
  else {
    const rest = cells.slice(1).map((cell, i) => {
      const name = head[i + 1];
      // Apart, "password" and its value would no longer look like a secret to the masking that follows.
      if (!cell || maskText(`${name}: ${cell}`, { prose: true }).masked) return "";
      return cells.length > 2 && name ? `${name} ${cell}` : cell;
    });
    text = [cells[0], rest.filter(Boolean).join(", ")].filter(Boolean).join(": ");
  }
  return !text || /[.!?…]$/.test(text) ? text : `${text}.`;
}

export function createChunker(o: ChunkOptions = {}): Chunker {
  const firstMin = o.firstMin ?? CHUNK_FIRST_MIN;
  const firstClauseMin = o.firstClauseMin ?? CHUNK_FIRST_CLAUSE_MIN;
  const secondMin = o.secondMin ?? CHUNK_SECOND_MIN;
  const longSentence = o.longSentence ?? CHUNK_LONG_SENTENCE;
  const min = o.min ?? CHUNK_MIN;
  const max = o.max ?? CHUNK_MAX;
  let buf = ""; // the current line, not finished yet
  let taken = ""; // what of that line is out of `buf` already
  let pending = ""; // sentences merged so far, not sent yet
  let sent = 0;
  let fenced = false;
  /** `held`: the first row, a header only if the |---| line follows. */
  let table: { held: string[] | null; head: string[] | null } | null = null;
  let out: string[] = [];

  const emit = () => {
    if (pending) out.push(pending);
    pending = "";
    sent++;
  };
  /** One sentence joins the pending chunk; it goes out when it is long enough (or would pass `max`). */
  function add(sentence: string) {
    let s = sentence.trim().replace(HEADING_RE, "").replace(LIST_MARK_RE, "");
    if (!/[\p{L}\p{N}]/u.test(s)) return;
    if (pending && pending.length + 1 + s.length > max) emit();
    while (s.length > max) {
      const { head, tail } = hardCut(s, max);
      pending = pending ? `${pending} ${head}` : head;
      emit();
      s = tail;
    }
    if (!s) return;
    pending = pending ? `${pending} ${s}` : s;
    if (pending.length >= (sent === 0 ? firstMin : sent === 1 ? secondMin : min)) emit();
  }
  function endTable() {
    if (table?.held) add(rowText(table.held, null));
    table = null;
  }
  function row(text: string) {
    const cells = cellsOf(text);
    if (SEPARATOR_RE.test(text)) {
      if (table?.held) table = { held: null, head: table.held };
    } else if (!table) table = { held: cells, head: null };
    else {
      if (table.held) add(rowText(table.held, null));
      table.held = null;
      add(rowText(cells, table.head));
    }
  }
  /** A whole line: fences toggle, code is dropped, table rows are read, the rest is sentences; a line end closes the chunk when it is long enough. */
  function line(text: string) {
    const t = text.trim();
    const whole = taken + text;
    taken = "";
    if (t.startsWith("```") || t.startsWith("~~~")) {
      endTable();
      fenced = !fenced;
      return;
    }
    if (fenced) return;
    if (t.startsWith("|")) return row(t);
    endTable();
    const { done, rest } = sentencesOf(t);
    for (const s of done) add(s);
    add(rest.trim() && needsStop(whole) ? `${rest.trim()}.` : rest);
  }
  /** Moves the start of the open line out of `buf`, keeping `tail`. */
  function keep(tail: string) {
    taken += buf.slice(0, buf.length - tail.length);
    buf = tail;
  }
  /** The first chunk (or the second, in a long sentence), still open, ends at the first clause mark where it is long enough, so speech goes on sooner. */
  function clause(): boolean {
    if (sent === 1 && buf.trim().length < longSentence) return false;
    const least = sent === 0 ? firstClauseMin : secondMin;
    for (const m of buf.matchAll(CLAUSE_RE)) {
      const head = buf.slice(0, m.index + 1).trim();
      if ((pending ? pending.length + 1 : 0) + head.length < least) continue;
      if (head.split("`").length % 2 === 0) continue; // never inside `code`
      keep(buf.slice(m.index + 1));
      add(head);
      return true;
    }
    return false;
  }
  /** The part of the open line that is safe to speak already: whole sentences, or a long run cut at a comma or space. */
  function partial() {
    const t = buf.trimStart();
    if (fenced || t.startsWith("```") || t.startsWith("~~~") || t.startsWith("|") || "```".startsWith(t)) return; // may be code or a table row
    endTable();
    const { done, rest } = sentencesOf(buf);
    for (const s of done) add(s);
    keep(rest);
    while (sent < 2 && clause());
    while (buf.trim().length > max) {
      const { head, tail } = hardCut(buf.trim(), max);
      add(head);
      keep(tail);
    }
  }
  const take = () => {
    const r = out;
    out = [];
    return r;
  };

  return {
    push(delta) {
      buf += delta;
      for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
        const l = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        line(l);
      }
      partial();
      return take();
    },
    flush() {
      line(buf);
      buf = "";
      endTable();
      emit();
      fenced = false;
      sent = 0;
      return take();
    },
  };
}
