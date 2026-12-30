import { SPEECH_KEY_OPENAI, SPEECH_KEY_OPENROUTER, SPEECH_KEY_RETIRED, TTS_TOKEN_SECRET } from "../secrets/secrets.speech.names.ts";
import type { OldKey } from "./speech.types.ts";

// Who listens and speaks: only `local`, the engine on this computer (src/speech/local); where it can't run nobody does. The services
// of older versions are gone: their names are kept for past costs and for the keys that may still be saved.

export const SPEECH_PROVIDERS = { local: { name: "This computer" } } as const;

/** The services that are gone, whose keys may still be saved: named for the owner and removed when he says so, read for no call. */
export const OLD_KEYS: readonly (OldKey & { keyName: string })[] = [
  { id: "openai", name: "OpenAI", keyName: SPEECH_KEY_OPENAI },
  { id: "openrouter", name: "OpenRouter", keyName: SPEECH_KEY_OPENROUTER },
  { id: "server", name: "Custom", keyName: TTS_TOKEN_SECRET },
  { id: "groq", name: "Groq", keyName: SPEECH_KEY_RETIRED },
];
