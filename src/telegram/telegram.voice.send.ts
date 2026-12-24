import { randomUUID } from "node:crypto";
import type { VoiceHost } from "../voice/voice.host.ts";
import { plainLang, type PlainLang } from "../voice/voice.plain.ts";
import type { SentMedia, TelegramCallbacks } from "./telegram.contracts.ts";
import { pickLang, t } from "./telegram.lang.ts";
import { sendNote } from "./telegram.outbox.ts";
import { createRedactor } from "./telegram.redact.ts";
import { clipText } from "./telegram.text.ts";
import type { OutItem, TgApi, TgCallbackQuery } from "./telegram.types.ts";
import { toVoiceFile } from "./telegram.voice.audio.ts";
import { LISTEN_LABEL, LISTEN_MIN_CHARS, spokenForm } from "./telegram.voice.text.ts";

// Voice notes of the owner channel (docs/plans/telegram-voice.md): the note that answers a spoken message, made only
// after Telegram accepted the text, and the Listen press. A failure loses the sound, never the text.

/** A Listen button works this long. */
export const LISTEN_TTL_MS = 7 * 24 * 60 * 60_000;
/** A press is answered at the latest after this long; a later failure is told in a message. */
const PRESS_ANSWER_MS = 10_000;
/** Telegram shows a chat action for about 5 s, so it is repeated while a note is made. */
const ACTION_EVERY_MS = 4_000;
/** Spoken answers waiting for their text to go out; the oldest is forgotten beyond this. */
const PENDING_MAX = 50;
/** Bot API limit of the short text shown on a button press. */
const TOAST_MAX = 200;

export interface VoiceSendDeps {
  /** Text as audio through the speaking chain; absent = no notes and no Listen buttons. */
  makeAudio?: VoiceHost["makeAudio"];
  api: () => TgApi | null;
  chatId: () => number | null;
  callbacks: Pick<TelegramCallbacks, "issue" | "peek" | "redeem">;
  push: (item: OutItem) => void;
  redact: (text: string) => string;
  /** Vault values as they are now: `redact` knows only those of when Telegram started. */
  secrets: () => Promise<readonly string[]>;
  /** The owner's quiet hours are on: the note is sent silently. */
  quiet: (now: number) => boolean;
  language: () => string | null;
  /** Keeps a sent note in the conversation history; `copyOf`: the message it reads aloud. */
  record?: (m: SentMedia & { copyOf?: number }) => void;
  now: () => number;
  log: (line: string) => void;
  pressAnswerMs?: number;
}

export interface VoiceSend {
  /** What an answer's outbox item carries: the Listen button when it is long, a dedupe key when it answers a spoken message. */
  answer(text: string, spoken: boolean): Pick<OutItem, "buttons" | "dedupe">;
  /** The outbox sent `item`: a spoken answer gets its note now, as a reply to it. */
  sent(item: OutItem, ids: number[]): void;
  /** A note he asked for (`speak`), not a reply to a message; null when Telegram took it, else why not. */
  speak(text: string): Promise<string | null>;
  /** Handles a press on a Listen button; false for any other button. */
  press(q: TgCallbackQuery, ownerUserId: number): boolean;
}

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function createVoiceSend(d: VoiceSendDeps): VoiceSend {
  const pending = new Map<string, { text: string; lang: PlainLang }>();
  const pressed = new Set<string>();
  let queue: Promise<unknown> = Promise.resolve();

  /** Makes and uploads one note; null when Telegram took it, else why not. */
  async function make(text: string, lang: PlainLang, replyTo?: number): Promise<string | null> {
    const recording = () => {
      const chatId = d.chatId();
      void d.api()?.call("sendChatAction", { chat_id: chatId, action: "record_voice" }).catch((err: unknown) => d.log(`telegram: showing "recording voice" failed: ${msg(err)}`));
    };
    recording();
    const timer = setInterval(recording, ACTION_EVERY_MS);
    try {
      if (!d.makeAudio) return "no voice is available on this host";
      const spoken = await d.makeAudio(text, lang);
      if ("why" in spoken) return spoken.why;
      const out = await toVoiceFile(spoken.audio);
      if ("why" in out) return out.why;
      const messageId = await sendNote(d, out.file, out.filename, { replyTo, silent: d.quiet(d.now()) });
      const data = new Uint8Array(await out.file.arrayBuffer());
      d.record?.({ messageId, as: "document", name: out.filename, bytes: data.byteLength, mime: out.file.type, data, caption: t(lang).voiceLabel(), copyOf: replyTo });
      return null;
    } catch (err) {
      return msg(err);
    } finally {
      clearInterval(timer);
    }
  }

  /** Masked with the values of now. It has to run before `spokenForm`, whose cleaning changes a secret beyond recognition. */
  async function mask(text: string): Promise<string> {
    const values = await d.secrets().catch((err: unknown) => (d.log(`telegram: vault values unreadable for a voice note, masking patterns only: ${msg(err)}`), [] as string[]));
    return createRedactor(() => values)(d.redact(text));
  }

  /** One note at a time, in the order asked; `form` picks what is read from the freshly masked text. */
  function note(text: string, form: (masked: string) => string, lang: PlainLang, replyTo?: number): Promise<string | null> {
    const what = replyTo === undefined ? "asked for" : `for message ${replyTo}`;
    const job = queue.then(async () => make(form(await mask(text)), lang, replyTo)).then((why) => {
      if (why !== null) d.log(`telegram: voice note ${what} not sent: ${why}`);
      return why;
    });
    queue = job.catch((err: unknown) => d.log(`telegram: voice note ${what} failed: ${msg(err)}`));
    return job;
  }

  async function toast(queryId: string, text: string): Promise<void> {
    await d.api()?.call("answerCallbackQuery", { callback_query_id: queryId, text: clipText(text, TOAST_MAX) }).catch((err: unknown) => d.log(`telegram: answering a Listen press failed: ${msg(err)}`));
  }

  async function listen(q: TgCallbackQuery, ownerUserId: number, text: string, messageId: number): Promise<void> {
    const say = t(pickLang(d.language(), text));
    const job = note(text, (masked) => spokenForm(masked).full, plainLang(text), messageId);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), d.pressAnswerMs ?? PRESS_ANSWER_MS); });
    let why = await Promise.race([job, late]);
    clearTimeout(timer);
    if (why === "late") {
      await toast(q.id, "");
      why = await job;
      if (why !== null) d.push({ kind: "other", urgent: true, text: say.voiceFailed(why), why: "answer" });
    } else await toast(q.id, why === null ? "" : say.voiceFailed(why));
    if (why !== null) return;
    const g = d.callbacks.redeem(q, ownerUserId);
    if (g) await d.api()?.call("editMessageReplyMarkup", { chat_id: g.chatId, message_id: g.messageId, reply_markup: { inline_keyboard: [] } });
  }

  return {
    answer(text, spoken) {
      if (!d.makeAudio) return {};
      try {
        // Kept uncleaned: the note masks it again with the values of then, and cleans only after that.
        const masked = d.redact(text);
        const form = spokenForm(masked);
        if (!form.full) return {};
        const out: Pick<OutItem, "buttons" | "dedupe"> = {};
        if (form.full.length > LISTEN_MIN_CHARS) out.buttons = [[{ text: LISTEN_LABEL[form.lang], callback_data: d.callbacks.issue("voice.listen", masked, LISTEN_TTL_MS) }]];
        if (spoken) {
          out.dedupe = `spoken:${randomUUID()}`;
          pending.set(out.dedupe, { text: masked, lang: form.lang });
          if (pending.size > PENDING_MAX) pending.delete(pending.keys().next().value!);
        }
        return out;
      } catch (err) {
        d.log(`telegram: an answer goes out without voice: ${msg(err)}`);
        return {};
      }
    },
    sent(item, ids) {
      const waiting = item.dedupe ? pending.get(item.dedupe) : undefined;
      if (!waiting || !ids.length) return;
      pending.delete(item.dedupe!);
      void note(waiting.text, (masked) => spokenForm(masked).short, waiting.lang, ids[ids.length - 1]!);
    },
    speak: (text) => note(text, (masked) => masked, plainLang(text)),
    press(q, ownerUserId) {
      const g = d.callbacks.peek(q, ownerUserId);
      if (g?.action !== "voice.listen") return false;
      if (pressed.has(g.nonce)) void toast(q.id, "");
      else {
        pressed.add(g.nonce);
        void listen(q, ownerUserId, g.target, g.messageId)
          .catch((err: unknown) => d.log(`telegram: the Listen press on message ${g.messageId} failed: ${msg(err)}`))
          .finally(() => pressed.delete(g.nonce));
      }
      return true;
    },
  };
}
