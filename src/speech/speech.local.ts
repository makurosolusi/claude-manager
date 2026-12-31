import { DEFAULT_VOICE } from "../voice/voice.config.ts";
import { SPEAK_LANGUAGES, VOICES } from "./local/local.tts.ts";
import type { SpeechModel } from "./speech.types.ts";

// The models of "This computer", known without asking it. They cost nothing.

const listening = (id: string, name: string, languages: string[]): SpeechModel => ({
  id, provider: "local", role: "listen", name, languages, voices: [], price: { usd: 0, unit: "audio-hour" }, source: "builtin",
});

export const LOCAL_MODELS: readonly SpeechModel[] = [
  listening("tinyasr-id-ms", "TinyASR Indonesian and Malay", ["id", "ms"]),
  listening("tinyasr-en-es-it-pt", "TinyASR English, Spanish, Italian and Portuguese", ["en", "es", "it", "pt"]),
  {
    id: "supertonic-3", provider: "local", role: "speak", name: "Supertonic 3", languages: [...SPEAK_LANGUAGES, "ms"],
    voices: VOICES.map((id) => ({ id, label: id, gender: id.startsWith("F") ? "female" : "male", lang: null })),
    price: { usd: 0, unit: "mchar" }, source: "builtin", format: "wav", maxChars: 5_000,
  },
];

/** The model that listens in `lang`, undefined when none does. */
export const localListener = (lang: string): SpeechModel | undefined => LOCAL_MODELS.find((m) => m.role === "listen" && m.languages!.includes(lang));
/** The model that speaks `lang`, undefined when none does. */
export const localSpeaker = (lang: string): SpeechModel | undefined => LOCAL_MODELS.find((m) => m.role === "speak" && m.languages!.includes(lang));
/** `voice` when it is one of this computer's, else the default one. */
export const localVoice = (voice: string): string => VOICES.find((v) => v === voice) ?? DEFAULT_VOICE;
