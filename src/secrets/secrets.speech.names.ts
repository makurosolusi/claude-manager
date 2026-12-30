// Vault names of the speech keys. No imports here: secrets.names.ts reads them, and every tool-call hook loads that file.

/** Vault name of the speech server's bearer token (host-only: agents cannot read it). */
export const TTS_TOKEN_SECRET = "tts-token";
export const SPEECH_KEY_OPENAI = "speech-key-openai";
export const SPEECH_KEY_OPENROUTER = "speech-key-openrouter";
/** Key of the service that is gone longest, Groq (OLD_KEYS in speech.catalog.ts). */
export const SPEECH_KEY_RETIRED = "speech-key-groq";
