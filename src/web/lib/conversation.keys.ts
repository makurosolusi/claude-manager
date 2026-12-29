import type { SpeechReady } from "@/lib/speech.client.ts";
import { SPEECH_SETTINGS_HREF } from "@/lib/mic.record.ts";
import { CONV_SAY } from "@/lib/conversation.vad.ts";

// What a conversation needs before it can start (a computer that listens and speaks, a host that can speak), as plain sentences with
// the page that says more.

/** What a conversation still lacks, in plain words with the link that says why; null when it can start. */
export function missingKeys(r: SpeechReady): { text: string; href: string } | null {
  if (r.listen && r.speak) return null;
  return { text: !r.listen && !r.speak ? CONV_SAY.noKeys : r.listen ? CONV_SAY.noSpeakKey : CONV_SAY.noListenKey, href: SPEECH_SETTINGS_HREF };
}

/** The host's reason spoken replies can't start, as a sentence. */
export const hostWhy = (why: string | null): string =>
  why ? `Spoken replies can't start: ${why.charAt(0).toLowerCase()}${why.slice(1).replace(/\.$/, "")}.` : CONV_SAY.noSpeakKey;
