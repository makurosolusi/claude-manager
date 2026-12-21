// Cuts a streamed reply into speakable chunks, one sentence or a few merged, as the text arrives (T-802). Pure: no clock,
// no model. Fenced code and table lines are dropped; text is cut only at sentence ends, newlines, the first chunk's clause
// mark (T-827), or (when a sentence runs past `max`) at a comma or space, so a word, and with it a secret, is never split.

export interface ChunkOptions {
  /** The first chunk goes out as soon as it has this many characters at a sentence end, so speech starts early. */
  firstMin?: number;
  /** The first chunk may also end at a comma, semicolon or colon once it has this many characters (a sentence end that comes first still wins). */
  firstClauseMin?: number;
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

export function createChunker(o: ChunkOptions = {}): Chunker {
  const firstMin = o.firstMin ?? CHUNK_FIRST_MIN;
  const firstClauseMin = o.firstClauseMin ?? CHUNK_FIRST_CLAUSE_MIN;
  const min = o.min ?? CHUNK_MIN;
  const max = o.max ?? CHUNK_MAX;
  let buf = ""; // the current line, not finished yet
  let pending = ""; // sentences merged so far, not sent yet
  let first = true;
  let fenced = false;
  let out: string[] = [];

  const emit = () => {
    if (pending) out.push(pending);
    pending = "";
    first = false;
  };
  /** One sentence joins the pending chunk; it goes out when it is long enough (or would pass `max`). */
  function add(sentence: string) {
    let s = sentence.trim();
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
    if (pending.length >= (first ? firstMin : min)) emit();
  }
  /** A whole line: fences toggle, code and table lines are dropped, the rest is sentences; a line end closes the chunk when it is long enough. */
  function line(text: string) {
    const t = text.trim();
    if (t.startsWith("```") || t.startsWith("~~~")) {
      fenced = !fenced;
      return;
    }
    if (fenced || t.startsWith("|")) return;
    const { done, rest } = sentencesOf(t);
    for (const s of done) add(s);
    add(rest);
  }
  /** The first chunk, still open, ends at the first clause mark where it reaches `firstClauseMin`, so speech starts sooner. */
  function clause() {
    for (const m of buf.matchAll(CLAUSE_RE)) {
      const head = buf.slice(0, m.index + 1).trim();
      if ((pending ? pending.length + 1 : 0) + head.length < firstClauseMin) continue;
      buf = buf.slice(m.index + 1);
      return add(head);
    }
  }
  /** The part of the open line that is safe to speak already: whole sentences, or a long run cut at a comma or space. */
  function partial() {
    const t = buf.trimStart();
    if (fenced || t.startsWith("```") || t.startsWith("~~~") || t.startsWith("|") || "```".startsWith(t)) return; // may be code or a table row
    const { done, rest } = sentencesOf(buf);
    for (const s of done) add(s);
    buf = rest;
    if (first) clause();
    while (buf.trim().length > max) {
      const { head, tail } = hardCut(buf.trim(), max);
      add(head);
      buf = tail;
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
      emit();
      fenced = false;
      first = true;
      return take();
    },
  };
}
