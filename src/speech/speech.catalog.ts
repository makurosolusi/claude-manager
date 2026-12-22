import type { Config } from "../config/config.store.ts";
import { SPEECH_KEY_OPENAI, SPEECH_KEY_OPENROUTER, SPEECH_KEY_RETIRED, TTS_TOKEN_SECRET } from "../secrets/secrets.speech.names.ts";
import { providerAddress } from "./speech.address.ts";
import type { SpeechProviderId, SpeechRole } from "./speech.types.ts";

// The built-in speech providers, in the order they are shown. `server` is today's speech server (voice.baseUrl,
// voice.model, the tts-token key), so an existing setup keeps working with nothing rewritten; all three speak the same
// OpenAI-style API. Their addresses are in speech.address.ts.

export interface ProviderSpec {
  id: SpeechProviderId;
  name: string;
  can: readonly SpeechRole[];
  /** Vault name of the provider's key (host-only: src/secrets/secrets.names.ts). */
  keyName: string;
  /** Where the owner gets a key; null = his own server. */
  keyUrl: string | null;
  /** Listening model used only when the provider's own list can't be read. */
  listenModel?: string;
  speakModel?: string;
  /** GET path that proves a key works. */
  keyCheckPath?: string;
  /** Has a free tier. */
  free?: true;
}

export { SPEECH_KEY_OPENAI, SPEECH_KEY_OPENROUTER };
/** A provider that is gone. Its key stays host-only in the vault until the owner removes it, and is never sent to any provider. */
export const RETIRED_PROVIDER = { id: "groq", name: "Groq", keyName: SPEECH_KEY_RETIRED } as const;
export { NO_KEY, sendsKey } from "./speech.http.ts";

export const SPEECH_PROVIDERS: Readonly<Record<SpeechProviderId, ProviderSpec>> = {
  openai: {
    id: "openai", name: "OpenAI", can: ["listen", "speak"], keyName: SPEECH_KEY_OPENAI, keyUrl: "https://platform.openai.com/api-keys",
    listenModel: "gpt-transcribe", keyCheckPath: "/models",
  },
  openrouter: {
    // Its model lists answer anyone, so the key is checked at /key (https://openrouter.ai/docs/api-reference/limits, 2026-12-22).
    id: "openrouter", name: "OpenRouter", can: ["listen", "speak"], keyName: SPEECH_KEY_OPENROUTER, keyUrl: "https://openrouter.ai/keys",
    listenModel: "openai/whisper-large-v3-turbo", speakModel: "microsoft/mai-voice-2.1-flash", keyCheckPath: "/key",
  },
  // `server` keeps its id, address (voice.baseUrl) and key (tts-token); only its display name is "Custom".
  server: { id: "server", name: "Custom", can: ["listen", "speak"], keyName: TTS_TOKEN_SECRET, keyUrl: null },
};
export const SPEECH_PROVIDER_IDS = Object.keys(SPEECH_PROVIDERS) as SpeechProviderId[];

/** Listening models OpenRouter may list, best first (matched as the id's last part). */
export const LISTEN_MODEL_PREFERENCE: readonly string[] = ["whisper-large-v3-turbo", "whisper-large-v3"];

export const isProviderId = (v: unknown): v is SpeechProviderId => typeof v === "string" && Object.hasOwn(SPEECH_PROVIDERS, v);
export const canDo = (id: SpeechProviderId, role: SpeechRole): boolean => SPEECH_PROVIDERS[id].can.includes(role);

/** The provider's API base without a trailing slash; "" when the saved address can't be used. */
export const providerBase = (id: SpeechProviderId, c: Config): string => providerAddress(id, c).baseUrl;

/** The best listening model of an OpenRouter model list, else `fallback`. */
export function pickListenModel(ids: readonly string[], fallback: string): string {
  for (const want of LISTEN_MODEL_PREFERENCE) {
    const hit = ids.find((m) => m === want || m.endsWith(`/${want}`));
    if (hit) return hit;
  }
  return fallback;
}
