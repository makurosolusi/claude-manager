import { speechReady } from "@/lib/speech.client.ts";
import { getReplies, putReplies } from "@/lib/voice.replies.ts";
import { hostWhy, missingKeys, VOICE_SERVER_HREF } from "@/lib/conversation.keys.ts";
import { loadCuePrefs, type CuePrefs } from "@/lib/cue.options.ts";
import { loadBargeIn } from "@/lib/conversation.bargein.ts";

// What the conversation mic checks before its first turn (conversation.loop.ts): keys that listen and speak, a host that can speak,
// spoken replies on for this manager, the sound-cue settings and the "Interrupt by talking" switch (conversation.bargein.ts).

/** The note when spoken replies could not be turned on; the conversation goes on in text. */
export const repliesOffNote = (err: unknown) => `Spoken replies could not be turned on: ${(err as Error)?.message ?? String(err)}`;
export const warn = (what: string) => (err: unknown) => console.warn(`conversation: ${what}: ${(err as Error)?.message ?? String(err)}`);

export type Prepared = { end: { text: string; href: string } } | { wasOn: boolean; cues: CuePrefs; bargeIn: boolean };

/** Gets the conversation for `managerId` ready; null when `still()` turned false meanwhile (it was ended). */
export async function prepare(managerId: string, onNote: (note: string) => void, still: () => boolean): Promise<Prepared | null> {
  const [ready, replies, cues, bargeIn] = await Promise.all([speechReady(), getReplies().catch((err: unknown) => { warn("voice replies could not be read")(err); return null; }), loadCuePrefs(), loadBargeIn()]);
  if (!still()) return null;
  const missing = missingKeys(ready);
  if (missing) return { end: missing };
  // A key is saved but the host still can't speak (e.g. an unusable speech server address): its own reason.
  if (replies && !replies.ready) return { end: { text: hostWhy(replies.why), href: VOICE_SERVER_HREF } };
  const wasOn = replies?.web[managerId]?.on === true; // unknown counts as off, so the end turns replies back off
  // The host no longer turns replies on for a dictated message (T-815), so the conversation does, before the first turn (T-825).
  if (!wasOn) {
    const turnedOn = await putReplies(managerId, true).then(() => true, (err: unknown) => { onNote(repliesOffNote(err)); return false; });
    if (!still()) {
      // Ended while the switch was on its way: the end's "off" may have landed first, so send it again.
      if (turnedOn) putReplies(managerId, false).catch(warn(`voice replies of ${managerId} could not be turned off`));
      return null;
    }
  }
  return { wasOn, cues, bargeIn };
}
