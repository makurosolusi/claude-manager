import { getReply, sendWithReply } from "./chat.reply.ts";
import { loadPast } from "./quick.past.ts";
import { screenMode } from "./screen.mode.ts";
import type { Spoken } from "./workspace.client.ts";
import type { SentImage } from "./workspace.send.ts";

// Which typed words go to the quick agent of the mouse and keyboard first (docs/plans/on-screen-mode-t2674.md, D2), and the order
// they keep. In the first load: tiny, no model. A message that is no candidate is sent in the same step as before.

const MAX_CHARS = 200;
/** A draft this long that is a candidate gets the quick agent ready. */
const WARM_CHARS = 4;
/** A "/" without a digit on both sides, "~", code, an address, a task number, a mention, a code file or a work word. */
const WORK = [
  /`|~|(?<!\d\s?)\/|\/(?!\s?\d)/,
  /\bT-\d+|#\d+|@[\p{L}\p{N}_]/iu,
  /\.(?:tsx?|jsx?|json|css|html|md|py|sh|swift|sql|yml)\b/i,
  /\b(?:test|tes|build|commit|push|merge|deploy|branch|pr|git|bun|npm|script|server|release|rilis|worker|agent|manager)\b/i,
];
const SCREEN_VERB = /^(?:(?:tolong|coba|mohon|bisa|ayo|sekarang|lalu|terus|please|can you|could you|now|then)[\s,]+)*(?:buka|bukain|bukakan|jalankan|klik|ketik|ketikkan|tekan|gulir|tutup|open|launch|click|type|press|scroll|close)(?![\p{L}\p{N}-])/iu;

export function forScreen(m: { text: string; mode: boolean; images: number; question: boolean; dictated: boolean; reply: boolean }): boolean {
  const text = m.text.trim();
  if (m.images || m.question || m.dictated || m.reply) return false;
  if (!text || text.length > MAX_CHARS || /[\r\n]/.test(text) || WORK.some((r) => r.test(text))) return false;
  return m.mode || SCREEN_VERB.test(text);
}

type Typed = Pick<typeof import("./screen.typed.ts"), "runTyped" | "warm">;
const loadTyped = (): Promise<Typed> => import("./screen.typed.ts");
/** A load that hangs (a slow or dropped tunnel) holds his message this long at most. */
const LOAD_MS = 3_000;

/** The typed route, or a rejection when it is not there in time; arriving later it does nothing for that message. */
function inTime(load: () => Promise<Typed>): Promise<Typed> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("not loaded in time")), LOAD_MS); });
  return Promise.race([load(), late]).finally(() => clearTimeout(timer));
}

/** How often a first character reads the mode, at most, and how long a send waits for that read. */
const READ_GAP_MS = 2_000, READ_WAIT_MS = 300;
/** Chats whose box has text, when each last read the mode for that, and the read that is still out. */
const drafting = new Set<string>();
const readAt = new Map<string, number>();
const reading = new Map<string, Promise<void>>();

/** His box went from empty to text: the manager may have turned the mode on since the last read. */
function look(chat: string, read: (chat: string) => Promise<void>): void {
  if (Date.now() - (readAt.get(chat) ?? -READ_GAP_MS) < READ_GAP_MS) return;
  readAt.set(chat, Date.now());
  const run: Promise<void> = read(chat)
    .catch((err: unknown) => console.warn(`screen: reading the mode of ${chat} failed`, err))
    .finally(() => { if (reading.get(chat) === run) reading.delete(chat); });
  reading.set(chat, run);
}

/** The message of each chat that is being judged: the next one waits, so the order of his words stays. */
const judging = new Map<string, Promise<void>>();

export interface BoxSend {
  chat: string;
  out: {
    send(text: string, images?: SentImage[], now?: boolean, question?: boolean, dictated?: Spoken, landed?: () => void, uuid?: string, named?: boolean): Promise<boolean>;
    hold(text: string, images?: number): (() => void) & { took?(): void };
  };
  /** Send now needs a chat that was just read. */
  fresh: boolean;
  uuid(text: string): string | undefined;
  /** It ends with the ref line that names it. */
  named(text: string): boolean;
  /** The words in the chat's box, null once it is off the screen. */
  box(): string | null;
  /** He sends: what the page does at once. */
  leaving(): void;
  load?: () => Promise<Typed>;
  read?: (chat: string) => Promise<void>;
}

type Send = (text: string, images: SentImage[], question?: boolean, dictated?: Spoken, landed?: () => void) => Promise<boolean>;

/** `onSend`, `onSendNow` and `onDraft` of the message box. */
export function boxSends(d: BoxSend): { onSend: Send; onSendNow: Send; onDraft(text: string, images: number): void } {
  const { chat, out } = d;
  const load = d.load ?? loadTyped;
  const read = d.read ?? loadPast;

  /** `replied`: he had picked a message to reply to when he sent this one. */
  function route(text: string, images: SentImage[], question: boolean, dictated: Spoken, landed: (() => void) | undefined, replied: boolean, waited: boolean): Promise<boolean> {
    const plain = () => out.send(text, images, false, question, dictated, landed, d.uuid(text), d.named(text));
    // A reply picked while these words waited belongs to his next message.
    const ordinary = () => (waited && !replied ? plain()
      : sendWithReply(chat, text, (sent) => out.send(sent, images, false, question, dictated, landed, d.uuid(text), d.named(text)), d.box, () => out.hold(text, images.length)));
    const ahead = judging.get(chat);
    if (ahead) {
      const off = out.hold(text, images.length);
      return ahead.then(() => { off(); return route(text, images, question, dictated, landed, replied, true); });
    }
    const takes = (mode: boolean) => forScreen({ text, mode, images: images.length, question, dictated: !!dictated, reply: replied });
    /** Holds his words and keeps the next message behind them until the returned call. */
    const claim = () => {
      const off = out.hold(text);
      let release = () => {};
      judging.set(chat, new Promise<void>((done) => { release = () => { judging.delete(chat); done(); }; }));
      return { off, release };
    };
    // Only words that the mode would change wait for the read of it that is on its way.
    const coming = reading.get(chat);
    if (coming && !screenMode(chat) && !takes(false) && takes(true)) {
      const held = claim();
      let timer: ReturnType<typeof setTimeout> | undefined;
      return Promise.race([coming, new Promise<void>((r) => { timer = setTimeout(r, READ_WAIT_MS); })]).then(() => {
        clearTimeout(timer);
        reading.delete(chat);
        held.off();
        held.release();
        return route(text, images, question, dictated, landed, replied, true);
      });
    }
    if (!takes(!!screenMode(chat))) return ordinary();
    const { off, release } = claim();
    let sent = false;
    let released = false;
    const free = () => { if (!released) { released = true; release(); } };
    const send = () => {
      sent = true;
      const going = plain();
      free();
      return going;
    };
    return inTime(load)
      .then((m) => m.runTyped({ managerId: chat, text, off, took: off.took, send }))
      .catch((err: unknown) => {
        console.warn(`screen: the typed route of ${chat} failed`, err);
        if (sent) return false; // the send's own failure: the bubble says it
        off();
        return send();
      })
      .finally(free);
  }

  return {
    onSend: (text, images, question = false, dictated = false, landed) => {
      d.leaving();
      return route(text, images, question, dictated, landed, !!getReply(chat), false);
    },
    onSendNow: (text, images, question, dictated, landed) => {
      d.leaving();
      return sendWithReply(chat, text, (sent) => out.send(sent, images, d.fresh, question, dictated, landed, undefined, d.named(text)), d.box, () => out.hold(text, images.length));
    },
    onDraft: (text, images) => {
      if (!text) drafting.delete(chat);
      else if (!drafting.has(chat)) {
        drafting.add(chat);
        look(chat, read);
      }
      if (text.trim().length < WARM_CHARS || !forScreen({ text, mode: !!screenMode(chat), images, question: false, dictated: false, reply: !!getReply(chat) })) return;
      void load().then((m) => m.warm(chat)).catch((err: unknown) => console.warn(`screen: getting ready for ${chat} failed`, err));
    },
  };
}
