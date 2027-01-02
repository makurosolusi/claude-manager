import { createChunker, type Chunker } from "./voice.chunks.ts";

// Which of a manager's words are read out, each once (T-2345). A message reaches the host as text deltas and then whole, or only whole:
// words before a tool call often come as a finished block, sometimes under the msgId of text that did stream. So a finished message is
// compared by its text with what streamed, and only what did not stream is read from it. White space is left out of the comparison. One
// reader serves all turns of a manager: a message can come again after its turn is over. Pure.

export interface ReaderOut {
  /** A message begins: whether it is read out. */
  begin(): boolean;
  /** `msgId`: of the message the chunk is from; "" when it has none. */
  say(chunk: string, msgId: string): void;
  /** The message that was read is complete, `chars` long. */
  next(chars: number): void;
  /** A message that `begin` refused is complete. */
  skip(chars: number): void;
}
/** Streamed messages remembered until their finished message comes. */
const PAST_MAX = 8;
/** Messages remembered, so that one is not read again. */
const TOLD_MAX = 64;

/** A message being streamed; `text` is what of it no finished message has confirmed yet, `chars` how much came. `raw`: all its words so far
 *  while it is not read and still may be (`take`); else null. */
interface Live { msgId: string; text: string; chars: number; read: boolean; muted: boolean; raw: string | null; chunker: Chunker }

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
  /** The finished texts of each msgId, the latest ones: the same line again is not read again. */
  private readonly told = new Map<string, Set<string>>();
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
    if (!this.live) {
      const read = this.out.begin();
      this.live = { msgId, text: "", chars: 0, read, muted: false, raw: read ? null : "", chunker: createChunker() };
    }
    const l = this.live;
    l.text += t;
    this.push(l, text);
  }

  message(msgId: string, text: string): void {
    const t = bare(text);
    if (msgId && this.known(msgId, t)) return;
    this.ahead.text = "";
    const l = this.live;
    if (l && t.startsWith(l.text)) {
      this.push(l, cutAt(text, l.text.length)[1]);
      this.ahead = { msgId, text: t.slice(l.text.length) };
      return this.finish();
    }
    if (l?.text.startsWith(t)) return void (l.text = l.text.slice(t.length));
    if (l && t.endsWith(l.text)) {
      this.finish();
      return this.whole(msgId, cutAt(text, t.length - l.text.length)[0]);
    }
    const i = this.past.findIndex((p) => p.msgId === msgId && (t.startsWith(p.text) || t.endsWith(p.text)));
    if (i >= 0) {
      const [p] = this.past.splice(i, 1);
      return this.whole(msgId, t.startsWith(p!.text) ? cutAt(text, p!.text.length)[1] : cutAt(text, t.length - p!.text.length)[0]);
    }
    if (l?.msgId === msgId) return void this.held.push(text);
    this.leave();
    this.whole(msgId, text);
  }

  /** The turn is over: what is left of it is read. */
  end(): void {
    if (this.live?.msgId) this.leave(); // its finished message may still come
    else this.finish();
  }

  /** The rest of the message being written is not read, nor what waits behind it; the next one is asked for again. */
  mute(): void {
    if (this.live?.read) Object.assign(this.live, { read: false, muted: true });
    if (this.live) this.live.raw = null; // `take` does not bring it back
    if (this.live?.msgId === "") this.live = null; // the next message could not be told from it
    this.held = [];
  }

  /** Reading was switched on: the message being written is asked for again and, on a yes, read from its first word. Not one that was muted. */
  take(): void {
    const l = this.live;
    if (!l || l.raw === null || !this.out.begin()) return;
    const raw = l.raw;
    Object.assign(l, { read: true, raw: null });
    this.say(l.msgId, l.chunker.push(raw));
  }

  /** Whether this finished text of `msgId` came before; it is remembered. */
  private known(msgId: string, t: string): boolean {
    const texts = this.told.get(msgId) ?? new Set<string>();
    if (texts.has(t)) return true;
    this.told.set(msgId, texts.add(t));
    if (this.told.size > TOLD_MAX) this.told.delete(this.told.keys().next().value!);
    return false;
  }
  private push(l: Live, text: string): void {
    l.chars += text.length;
    if (l.read) this.say(l.msgId, l.chunker.push(text));
    else if (l.raw !== null) l.raw += text;
  }
  private say(msgId: string, chunks: string[]): void {
    for (const c of chunks) this.out.say(c, msgId);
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
      this.say(l.msgId, l.chunker.flush());
      this.out.next(l.chars);
    } else if (l && !l.muted) this.out.skip(l.chars);
    for (const text of this.held.splice(0)) this.whole(l?.msgId ?? "", text); // held texts are of the message that was live
  }
  private whole(msgId: string, text: string): void {
    if (!text.trim()) return;
    if (!this.out.begin()) return this.out.skip(text.length);
    const c = createChunker();
    this.say(msgId, [...c.push(text), ...c.flush()]);
    this.out.next(text.length);
  }
}
