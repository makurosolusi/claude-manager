import type { Config } from "../config/config.store.ts";
import { TTS_TOKEN_SECRET, voiceSettings } from "../voice/voice.config.ts";
import type { SpeechProviderId, SpeechRole } from "./speech.types.ts";

// The built-in speech providers. `server` is today's speech server (voice.baseUrl, voice.model, the tts-token key), so an
// existing setup keeps working with nothing rewritten; groq and openrouter speak the same OpenAI-style API.

export interface ProviderSpec {
  id: SpeechProviderId;
  name: string;
  can: readonly SpeechRole[];
  /** Vault name of the provider's key (host-only: src/secrets/secrets.names.ts). */
  keyName: string;
  /** Where the owner gets a key; null = his own server. */
  keyUrl: string | null;
  /** Fixed API base; null = read from the config (`server`). */
  base: string | null;
  /** Listening model; for openrouter the fallback when its model list has none of LISTEN_MODEL_PREFERENCE. */
  listenModel?: string;
  speakModel?: string;
  /** Listening price per audio hour, and the least seconds billed per request. */
  usdPerHour?: number;
  minSeconds?: number;
  /** GET path that proves a key works. */
  keyCheckPath?: string;
  /** Has a free tier (the owner is told to add a free key). */
  free?: true;
  /** The only languages its speaking models speak (absent = any). */
  speakLangs?: readonly string[];
}

export const SPEECH_KEY_GROQ = "speech-key-groq";
export const SPEECH_KEY_OPENROUTER = "speech-key-openrouter";
export { NO_KEY, sendsKey } from "./speech.http.ts";

export const SPEECH_PROVIDERS: Readonly<Record<SpeechProviderId, ProviderSpec>> = {
  // `server` keeps its id, address (voice.baseUrl) and key (tts-token); only its display name is "Custom".
  server: { id: "server", name: "Custom", can: ["listen", "speak"], keyName: TTS_TOKEN_SECRET, keyUrl: null, base: null },
  groq: {
    id: "groq", name: "Groq", can: ["listen", "speak"], keyName: SPEECH_KEY_GROQ, keyUrl: "https://console.groq.com/keys", base: "https://api.groq.com/openai/v1",
    listenModel: "whisper-large-v3-turbo", speakModel: "canopylabs/orpheus-v1-english", usdPerHour: 0.04, minSeconds: 10, keyCheckPath: "/models", free: true, speakLangs: ["en", "ar"],
  },
  openrouter: {
    id: "openrouter", name: "OpenRouter", can: ["listen", "speak"], keyName: SPEECH_KEY_OPENROUTER, keyUrl: "https://openrouter.ai/keys", base: "https://openrouter.ai/api/v1",
    listenModel: "openai/whisper-large-v3-turbo", speakModel: "microsoft/mai-voice-2.1-flash", keyCheckPath: "/models",
  },
};
export const SPEECH_PROVIDER_IDS = Object.keys(SPEECH_PROVIDERS) as SpeechProviderId[];

/** Listening models OpenRouter may list, best first (matched as the id's last part). */
export const LISTEN_MODEL_PREFERENCE: readonly string[] = ["whisper-large-v3-turbo", "whisper-large-v3"];

export const isProviderId = (v: unknown): v is SpeechProviderId => typeof v === "string" && Object.hasOwn(SPEECH_PROVIDERS, v);
export const canDo = (id: SpeechProviderId, role: SpeechRole): boolean => SPEECH_PROVIDERS[id].can.includes(role);

/** The provider's API base without a trailing slash; "" when the server address can't be used (voice.addressProblem). */
export const providerBase = (id: SpeechProviderId, c: Config): string => SPEECH_PROVIDERS[id].base ?? voiceSettings(c).baseUrl;

/** The best listening model of an OpenRouter model list, else `fallback`. */
export function pickListenModel(ids: readonly string[], fallback: string): string {
  for (const want of LISTEN_MODEL_PREFERENCE) {
    const hit = ids.find((m) => m === want || m.endsWith(`/${want}`));
    if (hit) return hit;
  }
  return fallback;
}

/** The catalog price of `seconds` of listening (billed at least `minSeconds`); null when unpriced or the length is unknown. */
export function listenPrice(id: SpeechProviderId, seconds: number | null): number | null {
  const p = SPEECH_PROVIDERS[id];
  if (p.usdPerHour === undefined || seconds === null) return null;
  return (Math.max(seconds, p.minSeconds ?? 0) / 3600) * p.usdPerHour;
}
