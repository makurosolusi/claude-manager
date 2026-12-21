import { OPENROUTER_HREF, type SpeechReady } from "@/lib/speech.client.ts";
import { SPEECH_SETTINGS_HREF } from "@/lib/mic.record.ts";
import { CONV_SAY } from "@/lib/conversation.vad.ts";

// What a conversation needs before it can start (the keys that listen and speak, a host that can speak), as plain sentences with the
// Settings › Voice row that fixes each.

/** What a conversation still lacks, in plain words with the Settings › Voice row that fixes it; null when it can start. */
export function missingKeys(r: SpeechReady): { text: string; href: string } | null {
  if (!r.listen && !r.speak) return { text: CONV_SAY.noKeys, href: OPENROUTER_HREF };
  if (!r.listen) return { text: CONV_SAY.noListenKey, href: SPEECH_SETTINGS_HREF };
  if (!r.speak) return { text: CONV_SAY.noSpeakKey, href: OPENROUTER_HREF };
  return null;
}

/** Manager voice › Speech server (address, model, language). */
export const VOICE_SERVER_HREF = "#/settings/voice?focus=voice-server";
/** The host's reason spoken replies can't start, as a sentence. */
export const hostWhy = (why: string | null): string =>
  why ? `Spoken replies can't start: ${why.charAt(0).toLowerCase()}${why.slice(1).replace(/\.$/, "")}.` : CONV_SAY.noSpeakKey;
