import type { SpeechVoice } from "./speech.types.ts";

// Curated facts about voices the providers list by id only (pure; used by the server and the dashboard): gender, a one-word
// style and a display name per voice, and the languages of a model family. Only what a cited source says is here; any
// voice or model not in these tables stays unknown (null), never guessed. Checked 2026-12-22.

type Gender = SpeechVoice["gender"];
interface Family {
  /** Matches the model id (OpenRouter "google/gemini-2.5-flash-tts", or a provider's own id). */
  match: RegExp;
  /** Lower-case primary language tags the model speaks. */
  languages?: readonly string[];
  /** Display name -> [gender, style]; looked up case-insensitively. */
  voices?: Readonly<Record<string, readonly [Gender, string?]>>;
  /** For families whose voice ids encode the facts. */
  rule?: (voiceId: string) => Partial<SpeechVoice> | null;
}

/**
 * Gemini TTS prebuilt voices. Styles: https://ai.google.dev/gemini-api/docs/speech-generation#prebuilt-voices.
 * Genders: the same 30 voices in Google's Chirp 3: HD list, https://cloud.google.com/text-to-speech/docs/chirp3-hd.
 */
const GEMINI: Readonly<Record<string, readonly [Gender, string]>> = {
  Zephyr: ["female", "Bright"], Puck: ["male", "Upbeat"], Charon: ["male", "Informative"], Kore: ["female", "Firm"],
  Fenrir: ["male", "Excitable"], Leda: ["female", "Youthful"], Orus: ["male", "Firm"], Aoede: ["female", "Breezy"],
  Callirrhoe: ["female", "Easy-going"], Autonoe: ["female", "Bright"], Enceladus: ["male", "Breathy"], Iapetus: ["male", "Clear"],
  Umbriel: ["male", "Easy-going"], Algieba: ["male", "Smooth"], Despina: ["female", "Smooth"], Erinome: ["female", "Clear"],
  Algenib: ["male", "Gravelly"], Rasalgethi: ["male", "Informative"], Laomedeia: ["female", "Upbeat"], Achernar: ["female", "Soft"],
  Alnilam: ["male", "Firm"], Schedar: ["male", "Even"], Gacrux: ["female", "Mature"], Pulcherrima: ["female", "Forward"],
  Achird: ["male", "Friendly"], Zubenelgenubi: ["male", "Casual"], Vindemiatrix: ["female", "Gentle"], Sadachbia: ["male", "Lively"],
  Sadaltager: ["male", "Knowledgeable"], Sulafat: ["female", "Warm"],
};
/** Gemini 2.5 TTS generally available languages: https://cloud.google.com/text-to-speech/docs/gemini-tts (language availability). */
const GEMINI_25_LANGS = ["ar", "bn", "nl", "en", "fr", "de", "hi", "id", "it", "ja", "ko", "mr", "pl", "pt", "ro", "ru", "es", "ta", "te", "th", "tr", "uk", "vi"] as const;

/**
 * ElevenLabs default (premade) voices: `labels.gender` and the first word of the name's tagline ("Sarah - Mature, Reassuring,
 * Confident") from GET https://api.elevenlabs.io/v1/voices. River is labelled "neutral": no gender.
 */
const ELEVEN: Readonly<Record<string, readonly [Gender, string]>> = {
  Roger: ["male", "Laid-back"], Sarah: ["female", "Mature"], Laura: ["female", "Enthusiast"], Charlie: ["male", "Deep"],
  George: ["male", "Warm"], Callum: ["male", "Husky"], River: [null, "Relaxed"], Harry: ["male", "Fierce"], Liam: ["male", "Energetic"],
  Alice: ["female", "Clear"], Matilda: ["female", "Knowledgeable"], Will: ["male", "Relaxed"], Jessica: ["female", "Playful"],
  Eric: ["male", "Smooth"], Bella: ["female", "Professional"], Chris: ["male", "Charming"], Brian: ["male", "Deep"],
  Daniel: ["male", "Steady"], Lily: ["female", "Velvety"], Adam: ["male", "Dominant"], Bill: ["male", "Wise"],
};
/** Flash v2.5's 32 languages: https://elevenlabs.io/docs/overview/capabilities/voices (supported languages). */
const ELEVEN_FLASH_25_LANGS = [
  "en", "ja", "zh", "de", "hi", "fr", "ko", "pt", "it", "es", "id", "nl", "tr", "fil", "pl", "sv",
  "bg", "ro", "ar", "cs", "el", "fi", "hr", "ms", "sk", "da", "ta", "uk", "ru", "hu", "no", "vi",
] as const;

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** Kokoro voice ids: language letter, gender letter, name ("af_heart" = American English, female, Heart): https://huggingface.co/hexgrad/Kokoro-82M/blob/main/VOICES.md */
const KOKORO_LANG: Readonly<Record<string, string>> = { a: "en", b: "en", e: "es", f: "fr", h: "hi", i: "it", j: "ja", p: "pt", z: "zh" };
function kokoro(voiceId: string): Partial<SpeechVoice> | null {
  const m = /^([a-z])([fm])_([a-z]+)$/.exec(voiceId);
  const lang = m ? KOKORO_LANG[m[1]!] : undefined;
  if (!m || !lang) return null;
  return { name: cap(m[3]!), gender: m[2] === "f" ? "female" : "male", lang, from: "curated" };
}

/**
 * MAI-Voice-2.1 / 2.1-Flash speakers by gender, the same in every locale they speak ("id-ID-Grant:MAI-Voice-2.1-Flash"):
 * https://learn.microsoft.com/en-us/azure/ai-services/speech-service/mai-voices (Prebuilt voices › Managed voices and styles).
 */
const MAI_21: Readonly<Record<string, Gender>> = { grant: "male", harper: "female" };
function mai21(voiceId: string): Partial<SpeechVoice> | null {
  const person = /^[a-z]{2,3}-[A-Z]{2}-([A-Za-z]+):/.exec(voiceId)?.[1]?.toLowerCase();
  const gender = person ? MAI_21[person] : undefined;
  return gender ? { gender, from: "curated" } : null;
}

const FAMILIES: readonly Family[] = [
  { match: /mai-voice-2\.1/i, rule: mai21 },
  { match: /gemini-2\.5-[^/]*tts/i, languages: GEMINI_25_LANGS, voices: GEMINI },
  { match: /gemini-[^/]*tts/i, voices: GEMINI },
  { match: /eleven[-_]flash[-_]v2[._]5/i, languages: ELEVEN_FLASH_25_LANGS, voices: ELEVEN },
  { match: /eleven/i, voices: ELEVEN },
  { match: /kokoro/i, rule: kokoro },
];

const familyOf = (modelId: string): Family | undefined => FAMILIES.find((f) => f.match.test(modelId));
const lowered = new Map<Readonly<Record<string, unknown>>, Map<string, string>>();
/** The table's display name for `voiceId`, case-insensitive. */
function nameIn(table: Readonly<Record<string, unknown>>, voiceId: string): string | undefined {
  let index = lowered.get(table);
  if (!index) lowered.set(table, (index = new Map(Object.keys(table).map((k) => [k.toLowerCase(), k]))));
  return index.get(voiceId.toLowerCase());
}

/** What the tables know about `voiceId` of `modelId`: name, gender, style (and lang for rule families); {} when nothing. */
export function knownVoice(modelId: string, voiceId: string): Partial<SpeechVoice> {
  const f = familyOf(modelId);
  if (!f) return {};
  if (f.rule) return f.rule(voiceId) ?? {};
  const name = f.voices ? nameIn(f.voices, voiceId) : undefined;
  if (!name) return {};
  const [gender, style] = f.voices![name]!;
  return { name, gender, ...(style ? { style } : {}), from: "curated" };
}

/** The languages a model family speaks (lower-case primary tags), null when no source lists them. */
export function knownLanguages(modelId: string): string[] | null {
  const langs = familyOf(modelId)?.languages;
  return langs ? [...langs] : null;
}

/** The default preview and Try speaking sentence per language; English for any other. */
export const SAMPLE_TEXT: Readonly<Record<string, string>> = {
  id: "Halo, ini suara manajermu. Tugasmu sudah selesai dan siap dicek.",
  en: "Hi, this is your manager. Your task is done and ready to check.",
};
export const sampleText = (lang: string): string => SAMPLE_TEXT[lang] ?? SAMPLE_TEXT.en!;
