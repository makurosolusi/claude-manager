import type { TtsConfig } from "../voice/voice.tts.ts";
import type { ListedModel, ModelPrice, SpeechModel, SpeechProviderId, SpeechRole, VoiceUse } from "./speech.types.ts";

// What OpenAI's GET /models leaves out. It answers ids only, so what a model does, its price and its voices are built in
// here, and nowhere else. Checked 2026-12-22 against https://developers.openai.com/api/docs/models/all, /pricing,
// /guides/speech-to-text, /guides/realtime-transcription and /guides/text-to-speech. Which models exist always comes from
// the live list; an id this table doesn't know counts as unknown. A Custom server may be a proxy to OpenAI, so its ids are looked
// up here too, but its prices are its own: OpenAI's are never shown for it, only counted toward the cap of live sessions.
//
// OpenAI announced shutdowns: tts-1, tts-1-hd and gpt-4o-mini-tts on 2027-01-06 (no successor on /audio/speech);
// whisper-1 and gpt-4o-*transcribe* on 2027-02-26 (use gpt-transcribe).

interface Known {
  match: RegExp;
  /** Empty = not a voice model: left out of every list and count. */
  uses: readonly VoiceUse[];
  price?: ModelPrice;
  voices?: readonly string[];
}
const perMinute = (usd: number): ModelPrice => ({ usd: Number((usd * 60).toPrecision(6)), unit: "audio-hour" });
const VOICES = ["alloy", "ash", "coral", "echo", "fable", "onyx", "nova", "sage", "shimmer"] as const;
/** Snapshots carry a date: "gpt-4o-mini-tts-2025-12-15". */
const id = (name: string): RegExp => new RegExp(`^(?:${name})(?:-\\d{4}-\\d{2}-\\d{2}|-\\d{4}|-latest)?$`);

/** First match wins. */
const KNOWN: readonly Known[] = [
  { match: id("gpt-transcribe"), uses: ["listen", "live"], price: perMinute(0.0045) },
  { match: id("gpt-4o-transcribe"), uses: ["listen"], price: perMinute(0.006) },
  { match: id("gpt-4o-mini-transcribe"), uses: ["listen"], price: perMinute(0.003) },
  { match: id("gpt-4o-transcribe-diarize"), uses: ["listen"] },
  { match: id("whisper-1"), uses: ["listen"], price: perMinute(0.006) },
  { match: id("tts-1"), uses: ["speak"], price: { usd: 15, unit: "mchar" }, voices: VOICES },
  { match: id("tts-1-hd"), uses: ["speak"], price: { usd: 30, unit: "mchar" }, voices: VOICES },
  { match: id("gpt-4o-mini-tts"), uses: ["speak"], price: { usd: 12, unit: "mtoken-audio" }, voices: [...VOICES, "ballad", "verse", "marin", "cedar"] },
  { match: id("gpt-live-transcribe|gpt-realtime-whisper"), uses: ["live"], price: perMinute(0.017) },
  { match: id("gpt-realtime-translate"), uses: ["other"] },
  { match: id("gpt-live-[\\d.]+|gpt-realtime(?:-[\\d.]+)?(?:-mini)?|gpt-4o(?:-mini)?-realtime-preview"), uses: ["realtime"] },
  { match: id("gpt-audio(?:-[\\d.]+)?(?:-mini)?|gpt-4o(?:-mini)?-audio-preview"), uses: ["other"] },
  // Text, image, video, embedding and moderation families.
  { match: /^(?!.*(?:audio|realtime|live|transcri|tts|voice|speech|whisper|sovits))(?:gpt-|chatgpt-|o\d|codex|text-|omni-moderation|dall-e|sora|davinci|babbage|computer-use)/, uses: [] },
];

/** Best first; the first one the live list has is the automatic model. gpt-transcribe is the one OpenAI recommends; tts-1 has a price per character. */
const PREFERENCE: Readonly<Record<SpeechRole, readonly string[]>> = {
  listen: ["gpt-transcribe", "gpt-4o-transcribe", "gpt-4o-mini-transcribe", "whisper-1"],
  speak: ["tts-1", "gpt-4o-mini-tts", "tts-1-hd"],
};

/** The languages OpenAI's speaking models follow (Whisper's list in /guides/text-to-speech), as primary tags. */
const SPEAK_LANGS = [
  "af", "ar", "hy", "az", "be", "bs", "bg", "ca", "zh", "hr", "cs", "da", "nl", "en", "et", "fi", "fr", "gl", "de", "el", "he", "hi", "hu", "is", "id", "it", "ja", "kn", "kk",
  "ko", "lv", "lt", "mk", "ms", "mr", "mi", "ne", "no", "fa", "pl", "pt", "ro", "ru", "sr", "sk", "sl", "es", "sw", "sv", "tl", "ta", "th", "tr", "uk", "ur", "vi", "cy",
] as const;

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** An id without the vendor a proxy puts in front: "openai/gpt-realtime-2.1" is "gpt-realtime-2.1". */
const bareId = (model: string): string => model.replace(/^(?:.+\/)?openai\//, "");
const known = (model: string): Known | undefined => KNOWN.find((k) => k.match.test(bareId(model)));
/** What the table says `model` does: null = not in it, empty = not a voice model. */
export const knownUses = (model: string): readonly VoiceUse[] | null => known(model)?.uses ?? null;
/** OpenAI's price of `model`, null when the table has none. */
export const openAiPrice = (model: string): ModelPrice | null => known(model)?.price ?? null;
/** The voices of a known speaking model, with the languages they follow; null for any other. */
export const knownVoices = (model: string): Pick<SpeechModel, "voices" | "languages"> | null => {
  const voices = known(model)?.voices;
  return voices ? { voices: voices.map((v) => ({ id: v, label: cap(v), gender: null, lang: null, name: cap(v) })), languages: [...SPEAK_LANGS] } : null;
};
/** OpenAI's own name of the model a call runs, null when it isn't OpenAI's: at OpenAI every one is, on Custom the voice models the table knows. */
const openAiName = (provider: SpeechProviderId, model: string): string | null =>
  (provider === "openai" ? model : provider === "server" && knownUses(model)?.length ? bareId(model) : null);

/** The call that takes a model of these uses. */
export const roleOf = (uses: readonly VoiceUse[]): SpeechRole | null => (uses.includes("listen") ? "listen" : uses.includes("speak") ? "speak" : null);

/**
 * OpenAI's voice models from the ones it lists. `uses` is what the list itself said (a gateway at this address may; null =
 * nothing), else the table. An unknown id is kept with no uses; a model that isn't about voice is left out.
 */
export function fromOpenAi(listed: readonly { id: string; uses: VoiceUse[] | null }[]): ListedModel[] {
  return listed.flatMap(({ id: model, uses: said }): ListedModel[] => {
    const uses = said ?? knownUses(model);
    if (uses && !uses.length) return [];
    const role = roleOf(uses ?? []);
    return [{
      id: model, provider: "openai", role, name: model, languages: role === "speak" ? [...SPEAK_LANGS] : null,
      voices: knownVoices(model)?.voices ?? [], price: openAiPrice(model), source: "live", uses: [...(uses ?? [])], ...(role === "speak" ? { format: "mp3" as const } : {}),
    }];
  });
}

/**
 * The preferred of one provider's `models` for `role`: only that one competes for the automatic pick. All of them when none is
 * known, or when a Custom server has models of its own among them.
 */
export function openAiPreferred(models: readonly SpeechModel[], role: SpeechRole): SpeechModel[] {
  if (models.some((m) => openAiName(m.provider, m.id) === null)) return [...models];
  const best = PREFERENCE[role].map((want) => models.find((m) => bareId(m.id) === want)).find((m) => m !== undefined);
  return best ? [best] : [...models];
}

/** The price the monthly cap counts a live session of `m` at: its own, on Custom OpenAI's as the safe upper bound. */
export const livePrice = (m: ListedModel): ModelPrice | null => m.price ?? m.countedAt ?? null;
/**
 * The model of a live session: the first one listed that takes live audio, writes while it comes in and has a price to count
 * the cap with. gpt-transcribe takes live audio too, but writes only after a turn is committed, so it shows no words meanwhile.
 */
export const liveModel = (models: readonly ListedModel[]): ListedModel | undefined =>
  models.find((m) => !!m.uses?.includes("live") && livePrice(m)?.unit === "audio-hour" && !id("gpt-transcribe").test(bareId(m.id)));

/** The language field of a live session: gpt-live-transcribe takes `languages`, the older models `language`; none = detected. */
export const liveLanguage = (model: string, lang: string): { languages?: string[]; language?: string } =>
  !lang ? {} : bareId(model).startsWith("gpt-live-transcribe") ? { languages: [lang] } : { language: lang };

/** The realtime model that reads sentences aloud (speech.reader.ts). */
export const REALTIME_MODEL = "gpt-realtime-2.1-mini";
/** USD per 1M tokens. */
type RealtimePrice = Readonly<Record<"textIn" | "textCached" | "audioIn" | "audioCached" | "textOut" | "audioOut", number>>;
const MINI_USD: RealtimePrice = { textIn: 0.6, textCached: 0.06, audioIn: 10, audioCached: 0.3, textOut: 2.4, audioOut: 20 };
/** The realtime models that can read, best first. The full model's audio is $32 in and $64 out; its text is counted at the same price, which is never too little. */
const READERS: readonly { match: RegExp; usd: RealtimePrice }[] = [
  { match: id(REALTIME_MODEL), usd: MINI_USD },
  { match: id("gpt-realtime-2.1"), usd: { textIn: 32, textCached: 32, audioIn: 32, audioCached: 32, textOut: 64, audioOut: 64 } },
];
const readerUsd = (model: string): RealtimePrice => READERS.find((r) => r.match.test(bareId(model)))?.usd ?? MINI_USD;
/** The model of `models` that reads sentences aloud; one without a known price is never used, as the cap could not count it. */
export const realtimeModel = (models: readonly ListedModel[]): ListedModel | undefined =>
  READERS.map((r) => models.find((m) => !!m.uses?.includes("realtime") && r.match.test(bareId(m.id)))).find((m) => m !== undefined);
/** Audio the model speaks is counted at one token per 50 ms (/guides/voice-latency-cost). */
const AUDIO_TOKENS_PER_S = 20;
/** The voices Realtime offers, OpenAI's recommended ones first. */
export const REALTIME_VOICES = ["marin", "cedar", "alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse"] as const;
export type RealtimeVoice = (typeof REALTIME_VOICES)[number];
export const isRealtimeVoice = (v: unknown): v is RealtimeVoice => (REALTIME_VOICES as readonly unknown[]).includes(v);
/** The voice Realtime reads with: the owner's OpenAI voice when Realtime has it. */
export const realtimeVoice = (saved: string | undefined): RealtimeVoice => (isRealtimeVoice(saved) ? saved : REALTIME_VOICES[0]);

/** `response.usage` of a response.done, as far as the price needs it. */
export interface RealtimeUsage {
  input_tokens?: number;
  output_tokens?: number;
  input_token_details?: { audio_tokens?: number; cached_tokens?: number; cached_tokens_details?: { audio_tokens?: number } };
  output_token_details?: { audio_tokens?: number };
}
/** What a realtime response cost; null when the usage can't be counted. A missing detail counts at the dearer price (output as audio, input as not cached). */
export function realtimeUsd(u: RealtimeUsage | null | undefined, model: string = REALTIME_MODEL): number | null {
  const n = (v: unknown, none = 0): number => (typeof v === "number" ? v : none);
  const [input, output] = [n(u?.input_tokens, Number.NaN), n(u?.output_tokens, Number.NaN)];
  if (!(input >= 0 && output >= 0)) return null;
  const audioIn = n(u?.input_token_details?.audio_tokens);
  const audioCached = n(u?.input_token_details?.cached_tokens_details?.audio_tokens);
  const textCached = n(u?.input_token_details?.cached_tokens) - audioCached;
  const audioOut = n(u?.output_token_details?.audio_tokens, output);
  const p = readerUsd(model);
  return ((input - audioIn - textCached) * p.textIn + textCached * p.textCached + (audioIn - audioCached) * p.audioIn + audioCached * p.audioCached
    + (output - audioOut) * p.textOut + audioOut * p.audioOut) / 1_000_000;
}

/** Text tokens around a sentence: what the reader is told. */
const READ_PROMPT_TOKENS = 80;
const CHARS_PER_TEXT_TOKEN = 3;
/** The average speaking rate, in characters per second of speech. */
const CHARS_PER_S = 15;
/** About what reading `chars` characters costs; `audioSeconds` when the audio is known. */
export function estimateReadUsd(chars: number, audioSeconds = chars / CHARS_PER_S, model: string = REALTIME_MODEL): number {
  const p = readerUsd(model);
  return (audioSeconds * AUDIO_TOKENS_PER_S * p.audioOut + (READ_PROMPT_TOKENS + chars / CHARS_PER_TEXT_TOKEN) * p.textIn) / 1_000_000;
}

/**
 * The language and answer-format fields of a transcription: OpenAI's newer models take only `json`, and gpt-transcribe
 * `languages[]` instead of `language`, also behind a Custom address. Any other model gets the fields it always got.
 */
export function listenFields(provider: SpeechProviderId, model: string, lang: string): [name: string, value: string][] {
  const name = openAiName(provider, model);
  const newer = name !== null && !name.startsWith("whisper");
  const plural = name?.startsWith("gpt-transcribe") === true;
  return [...(lang ? [[plural ? "languages[]" : "language", lang] as [string, string]] : []), ["response_format", newer ? "json" : "verbose_json"]];
}

/** `cfg` for provider `id`: OpenAI's models take no `lang` field on /audio/speech (the text decides), so it is left out of the request. */
export function speakConfig(provider: SpeechProviderId, cfg: TtsConfig): TtsConfig {
  if (openAiName(provider, cfg.model) === null) return cfg;
  const { lang: _lang, ...rest } = cfg;
  return rest as TtsConfig; // JSON.stringify drops the missing field
}
