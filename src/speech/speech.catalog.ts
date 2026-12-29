import { SPEECH_KEY_OPENAI, SPEECH_KEY_OPENROUTER, SPEECH_KEY_RETIRED, TTS_TOKEN_SECRET } from "../secrets/secrets.speech.names.ts";
import type { Config } from "../config/config.store.ts";
import { LOCAL_BASE, localHere } from "./local/local.here.ts";
import type { OldKey, SpeechProviderId, SpeechRole } from "./speech.types.ts";

// The speech providers. Only `local`, the engine on this computer (src/speech/local), is ever used; where it can't run there is none.
// The others are gone: their names are kept for past costs and for the keys that may still be saved.

export interface ProviderSpec {
  id: SpeechProviderId;
  name: string;
  can: readonly SpeechRole[];
  /** Vault name of the provider's key (host-only: src/secrets/secrets.names.ts); null = it needs none (speech.keys.ts). */
  keyName: string | null;
  /** Where the owner gets a key; null = his own server or computer. */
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
/** The services that are gone, whose keys may still be saved: named for the owner and removed when he says so, read for no call. */
export const OLD_KEYS: readonly (OldKey & { keyName: string })[] = [
  { id: "openai", name: "OpenAI", keyName: SPEECH_KEY_OPENAI },
  { id: "openrouter", name: "OpenRouter", keyName: SPEECH_KEY_OPENROUTER },
  { id: "server", name: "Custom", keyName: TTS_TOKEN_SECRET },
  RETIRED_PROVIDER,
];

export const SPEECH_PROVIDERS: Readonly<Record<SpeechProviderId, ProviderSpec>> = {
  local: { id: "local", name: "This computer", can: ["listen", "speak"], keyName: null, keyUrl: null, free: true },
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
/** The providers there are on this computer. */
export const providerIds = (): SpeechProviderId[] => Object.keys(SPEECH_PROVIDERS).filter(isProviderId);

export const isProviderId = (v: unknown): v is SpeechProviderId => v === "local" && localHere();
/** Stage B: only for the modules it deletes (speech.probe.ts, speech.models.fetch.ts). No address but this computer's own. */
export const providerBase = (id: SpeechProviderId, _c: Config): string => (id === "local" ? LOCAL_BASE : "");
export const canDo = (id: SpeechProviderId, role: SpeechRole): boolean => isProviderId(id) && SPEECH_PROVIDERS[id].can.includes(role);
