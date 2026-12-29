import { createChunker, type Chunker } from "./voice.chunks.ts";

// Which words of a manager turn are read out, each once (T-2345). A message reaches the host as text deltas and then whole, or only whole:
// words before a tool call often come as a finished block, sometimes under the msgId of text that did stream. So a finished message is
// compared by its text with what streamed, and only what did not stream is read from it. White space is left out of the comparison. Pure.

export interface ReaderOut {
  /** A message begins: whether it is read out. */
  begin(): boolean;
  say(chunk: string): void;
  /** The message that was read is complete. */
  next(): void;
}
/** Streamed messages remembered until their finished message comes. */
const PAST_MAX = 8;

/** A message being streamed; `text` is what of it no finished message has confirmed yet. */
interface Live { msgId: string; text: string; read: boolean; chunker: Chunker }

const bare = (text: string) => text.replace(/\s+/g, "");
/** `text` cut after its first `n` characters that are not white space. */
function cutAt(text: string, n: number): [string, string] {
  let i = 0;
  for (let left = n; left > 0 && i < text.length; i++) if (!/\s/.test(text[i]!)) left--;
  return [text.slice(0, i), text.slice(i)];
}

export class TurnReader {
  private live: Live | null = null;
  private past: { msgId: string; text: string }[] = [];
  /** Finished messages that came while another part of the same one streams: read after it, so no word is cut in two. */
  private held: string[] = [];
  /** Read from a finished message, while its last deltas are still to come. */
  private ahead = { msgId: "", text: "" };
  /** The finished texts of one msgId: the same line again is not read again. */
  private told = { msgId: "", texts: new Set<string>() };
  constructor(private readonly out: ReaderOut) {}

  delta(msgId: string, text: string): void {
    const t = bare(text);
    if (this.ahead.text) {
      const early = this.ahead.msgId === msgId && this.ahead.text.startsWith(t);
      this.ahead.text = early ? this.ahead.text.slice(t.length) : "";
      if (early) return;
    }
    if (this.live && this.live.msgId !== msgId) this.leave(); // the next message of the turn (after a tool call): the last one is finished
    if (!this.live && !t) return;
    const l = (this.live ??= { msgId, text: "", read: this.out.begin(), chunker: createChunker() });
    l.text += t;
    if (l.read) this.say(l.chunker.push(text));
  }

  message(msgId: string, text: string): void {
    const t = bare(text);
    if (this.told.msgId !== msgId) this.told = { msgId, texts: new Set() };
    if (msgId && this.told.texts.has(t)) return;
    this.told.texts.add(t);
    this.ahead.text = "";
    const l = this.live;
    if (l && t.startsWith(l.text)) {
      if (l.read) this.say(l.chunker.push(cutAt(text, l.text.length)[1]));
      this.ahead = { msgId, text: t.slice(l.text.length) };
      return this.finish();
    }
    if (l?.text.startsWith(t)) return void (l.text = l.text.slice(t.length));
    if (l && t.endsWith(l.text)) {
      this.finish();
      return this.whole(cutAt(text, t.length - l.text.length)[0]);
    }
    const i = this.past.findIndex((p) => p.msgId === msgId && (t.startsWith(p.text) || t.endsWith(p.text)));
    if (i >= 0) {
      const [p] = this.past.splice(i, 1);
      return this.whole(t.startsWith(p!.text) ? cutAt(text, p!.text.length)[1] : cutAt(text, t.length - p!.text.length)[0]);
    }
    if (l?.msgId === msgId) return void this.held.push(text);
    this.leave();
    this.whole(text);
  }

  /** The turn is over: what is left of it is read. */
  end(): void {
    this.finish();
  }

  /** The rest of the message being written is not read; the next one is asked for again. */
  mute(): void {
    if (this.live) this.live.read = false;
  }

  private say(chunks: string[]): void {
    for (const c of chunks) this.out.say(c);
  }
  /** Ends the streamed message before its finished one came: that one is then not read again. */
  private leave(): void {
    if (this.live) this.past = [...this.past, { msgId: this.live.msgId, text: this.live.text }].slice(-PAST_MAX);
    this.finish();
  }
  private finish(): void {
    const l = this.live;
    this.live = null;
    if (l?.read) {
      this.say(l.chunker.flush());
      this.out.next();
    }
    for (const text of this.held.splice(0)) this.whole(text);
  }
  private whole(text: string): void {
    if (!text.trim() || !this.out.begin()) return;
    const c = createChunker();
    this.say([...c.push(text), ...c.flush()]);
    this.out.next();
  }
}
