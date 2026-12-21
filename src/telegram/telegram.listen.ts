import { loadConfigSync } from "../config/config.store.ts";
import { managersSettings } from "../config/config.managers.ts";
import { readVaultValue } from "../feedback/feedback.vault.ts";
import { SPEECH_PROVIDERS } from "../speech/speech.catalog.ts";
import { speechSettings } from "../speech/speech.config.ts";
import { SpeechHealth } from "../speech/speech.health.ts";
import { AUDIO_MAX_BYTES, AUDIO_MAX_SECONDS, transcribe } from "../speech/speech.listen.ts";
import type { Heard, HeardFail, SpeechProviderId } from "../speech/speech.types.ts";
import { appendUsage } from "../speech/speech.usage.ts";
import { plainLang } from "../voice/voice.plain.ts";
import { pickLang } from "./telegram.lang.ts";
import type { TgApi, TgMessage } from "./telegram.types.ts";

// A Telegram voice note becomes owner text: size and length are checked first, then the file is downloaded into memory
// and handed to the speech providers (speech.listen.ts). The audio is never written anywhere; logs keep no transcript.

/** Telegram sends voice notes as ogg/opus (`.oga`). */
const VOICE_MIME = "audio/ogg";

export type Listened = { text: string; notice: string | null } | { why: string };
export type Transcribe = (audio: Uint8Array, mime: string, hint: { seconds?: number }) => Promise<Heard | HeardFail>;

export interface ListenVoiceDeps {
  api: () => TgApi | null;
  transcribe: Transcribe;
  log: (line: string) => void;
}

const minutes = (seconds: number) => Math.ceil(seconds / 60);
export const SAY_VOICE = {
  long: (seconds: number) => `Voice notes up to ${AUDIO_MAX_SECONDS / 60} minutes are read; this one is ${minutes(seconds)} minutes. Send it in parts or type it.`,
  big: `Voice notes up to ${AUDIO_MAX_BYTES / 1024 / 1024} MB are read. Send it in parts or type it.`,
  fetch: "The voice note could not be downloaded; try again or type it.",
} as const;

/** The owner's voice note as text, or one plain sentence why not. Never throws. */
export async function listenVoice(m: TgMessage, d: ListenVoiceDeps): Promise<Listened> {
  const v = m.voice;
  if (!v) return { why: SAY_VOICE.fetch };
  if (v.duration > AUDIO_MAX_SECONDS) return { why: SAY_VOICE.long(v.duration) };
  if ((v.file_size ?? 0) > AUDIO_MAX_BYTES) return { why: SAY_VOICE.big };
  const api = d.api();
  if (!api?.file) return { why: SAY_VOICE.fetch };
  void api.call("sendChatAction", { chat_id: m.chat.id, action: "typing" }).catch((err: unknown) => d.log(`telegram: typing action not shown: ${(err as Error).message}`));
  let audio: Uint8Array;
  try {
    const f = await api.call<{ file_path?: string }>("getFile", { file_id: v.file_id });
    if (!f.file_path) throw new Error("getFile answered without a file path");
    audio = await api.file(f.file_path, AUDIO_MAX_BYTES);
  } catch (err) {
    d.log(`telegram: voice note ${m.message_id} not downloaded: ${(err as Error).message}`);
    return { why: SAY_VOICE.fetch };
  }
  const r = await d.transcribe(audio, VOICE_MIME, { seconds: v.duration });
  if ("text" in r) return { text: r.text, notice: r.notice };
  return { why: r.notice && r.notice !== r.why ? `${r.why}\n${r.notice}` : r.why };
}

/**
 * The canonical words a voice note stands for in the voice-replies switch (voice.words.ts): his own spoken message turns
 * spoken replies on, in the language he spoke ("saya" marks Indonesian for plainLang).
 */
export const voiceOnWords = (transcript: string): string => (plainLang(transcript) === "id" ? "saya mau mode suara" : "voice mode");

/** The host's transcriber: speech.listen order and keys read fresh per note, one health record for the process, usage appended. */
export function hostTranscriber(log: (line: string) => void): Transcribe {
  const health = new SpeechHealth();
  return async (audio, mime, hint) => {
    const c = loadConfigSync();
    const order = speechSettings(c).listen;
    const keys = new Map<SpeechProviderId, string | null>(await Promise.all(order.map(async (id) => [id, await readVaultValue(SPEECH_PROVIDERS[id].keyName)] as const)));
    return transcribe(audio, mime, hint, {
      order, key: (id) => keys.get(id) ?? null, lang: pickLang(managersSettings(c).settings.ownerLanguage, ""), health,
      usage: (row) => appendUsage(row), log: (line) => log(`telegram: ${line}`),
    });
  };
}
