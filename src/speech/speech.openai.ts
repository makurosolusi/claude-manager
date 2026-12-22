import type { TtsConfig } from "../voice/voice.tts.ts";
import type { ListedModel, ModelPrice, SpeechModel, SpeechProviderId, SpeechRole, VoiceUse } from "./speech.types.ts";

// What OpenAI's GET /models leaves out. It answers ids only, so what a model does, its price and its voices are built in
// here, and nowhere else. Checked 2026-12-22 against https://developers.openai.com/api/docs/models/all, /pricing,
// /guides/speech-to-text, /guides/realtime-transcription and /guides/text-to-speech. Which models exist always comes from
// the live list; an id this table doesn't know counts as unknown.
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
  { match: /^(?!.*(?:audio|realtime|live|transcri|tts|voice|speech|whisper))(?:gpt-|chatgpt-|o\d|codex|text-|omni-moderation|dall-e|sora|davinci|babbage|computer-use)/, uses: [] },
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

/** The call that takes a model of these uses. */
export const roleOf = (uses: readonly VoiceUse[]): SpeechRole | null => (uses.includes("listen") ? "listen" : uses.includes("speak") ? "speak" : null);

/**
 * OpenAI's voice models from the ones it lists. `uses` is what the list itself said (a gateway at this address may; null =
 * nothing), else the table. An unknown id is kept with no uses; a model that isn't about voice is left out.
 */
export function fromOpenAi(listed: readonly { id: string; uses: VoiceUse[] | null }[]): ListedModel[] {
  return listed.flatMap(({ id: model, uses: said }): ListedModel[] => {
    const k = KNOWN.find((x) => x.match.test(model));
    const uses = said ?? k?.uses;
    if (uses && !uses.length) return [];
    const role = roleOf(uses ?? []);
    return [{
      id: model, provider: "openai", role, name: model, languages: role === "speak" ? [...SPEAK_LANGS] : null,
      voices: (k?.voices ?? []).map((v) => ({ id: v, label: cap(v), gender: null, lang: null, name: cap(v) })),
      price: k?.price ? { ...k.price } : null, source: "live", uses: [...(uses ?? [])], ...(role === "speak" ? { format: "mp3" as const } : {}),
    }];
  });
}

/** The preferred of OpenAI's `models` for `role`: only that one competes for the automatic pick; all of them when none is known. */
export function openAiPreferred(models: readonly SpeechModel[], role: SpeechRole): SpeechModel[] {
  const best = PREFERENCE[role].map((want) => models.find((m) => m.id === want)).find((m) => m !== undefined);
  return best ? [best] : [...models];
}

/**
 * The model of a live session: the first one listed that takes live audio, writes while it comes in and has a price to count
 * the cap with. gpt-transcribe takes live audio too, but writes only after a turn is committed, so it shows no words meanwhile.
 */
export const openAiLiveModel = (models: readonly ListedModel[]): (ListedModel & { price: ModelPrice }) | undefined =>
  models.find((m): m is ListedModel & { price: ModelPrice } => !!m.uses?.includes("live") && m.price?.unit === "audio-hour" && !id("gpt-transcribe").test(m.id));

/** The language field of a live session: gpt-live-transcribe takes `languages`, the older models `language`; none = detected. */
export const liveLanguage = (model: string, lang: string): { languages?: string[]; language?: string } =>
  !lang ? {} : model.startsWith("gpt-live-transcribe") ? { languages: [lang] } : { language: lang };

/** The language and answer-format fields of a transcription: OpenAI's newer models take only `json`, and gpt-transcribe `languages[]` instead of `language`. */
export function listenFields(provider: SpeechProviderId, model: string, lang: string): [name: string, value: string][] {
  const newer = provider === "openai" && !model.startsWith("whisper");
  const plural = provider === "openai" && model.startsWith("gpt-transcribe");
  return [...(lang ? [[plural ? "languages[]" : "language", lang] as [string, string]] : []), ["response_format", newer ? "json" : "verbose_json"]];
}

/** `cfg` for provider `id`: OpenAI's /audio/speech has no `lang` field (the text decides), so it is left out of the request. */
export function speakConfig(provider: SpeechProviderId, cfg: TtsConfig): TtsConfig {
  if (provider !== "openai") return cfg;
  const { lang: _lang, ...rest } = cfg;
  return rest as TtsConfig; // JSON.stringify drops the missing field
}
