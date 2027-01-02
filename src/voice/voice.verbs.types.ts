import type { VoiceTestResult, VoiceTestWhere } from "./voice.explicit.ts";
import type { VoiceStatus } from "./voice.host.ts";
import type { RepliesState, SamplesResult, SpeakResult, VoiceScope } from "./voice.types.ts";

/**
 * Host verbs of the manager voice: status for Settings, a spoken test, a voice preview, "the owner is at a dashboard tab",
 * and speech on request (speak now, voice replies on/off, numbered samples, pick a voice).
 */
export const VOICE_VERBS = ["voice.status", "voice.test", "voice.preview", "voice.greet", "voice.seen", "voice.pages", "voice.ears", "voice.clip", "voice.stop", "voice.speak", "voice.quick", "voice.read", "voice.replies", "voice.samples", "voice.use"] as const;

/** `voice.read`: most parts, and most characters of all parts together, in one request. */
export const READ_MAX_PARTS = 1_000;
export const READ_MAX_CHARS = 300_000;

export interface VoiceVerbs {
  "voice.status": { args: Record<string, never>; result: VoiceStatus };
  /** `here`: the answer carries a clip `id` for the asking tab to play. */
  "voice.test": { args: { where?: VoiceTestWhere }; result: VoiceTestResult };
  /** A short sample of one voice as a clip `id`; not counted toward the hourly cap. */
  "voice.preview": { args: { voice: string }; result: VoiceTestResult };
  /** The next spoken greeting as a clip `id`; not counted toward the hourly cap. */
  "voice.greet": { args: Record<string, never>; result: VoiceTestResult };
  /** A dashboard tab reports in: `input` (default true) = the owner just used it; `visible && audio` = it can play a clip now. */
  "voice.seen": { args: { visible?: boolean; audio?: boolean; input?: boolean }; result: Record<string, never> };
  /** The dashboard server's own, with no route and no tool: how many dashboard pages are open, and how many of those have their voice on.
   *  It says nothing about the owner being there. Sent at a change, and every minute while a page is open. `talk`: in one of them a
   *  conversation by voice is open. */
  "voice.pages": { args: { open: number; on: number; talk?: true }; result: Record<string, never> };
  /** The dashboard server's own: the computer that watches this screen plays the answers (voice.ears.ts). `want`: a page here has its voice
   *  on while the screen is watched; it ends by itself when it is not repeated. `load` sends a clip ahead, `play` plays it there, `stop`
   *  silences it. `name`: that computer, null = there is none. How far it is comes as `ears` events. */
  "voice.ears": { args: { want?: boolean; load?: string; play?: string; stop?: true }; result: { name: string | null } };
  /** A clip made for a browser, as base64 mp3; null when it is gone (clips live 10 minutes). */
  "voice.clip": { args: { id: string }; result: string | null };
  /** The owner cut a spoken reply short in a tab (T-877): the rest of it is not made, this computer's player stops and every tab gets a
   *  stop frame. `stopped`: a reply was still being read out. */
  "voice.stop": { args: Record<string, never>; result: { stopped: boolean } };
  /** Speaks `text` now where the owner last wrote to `managerId`; only while he wrote to it in the last 15 minutes. */
  "voice.speak": { args: { managerId: string; text: string; webOnly?: boolean }; result: SpeakResult };
  /** One short sentence at once in a conversation with voice replies on, also in quiet hours. It stops what that manager's voice was
   *  reading; his own message with the same words, a moment later, does not stop it. `ownerAt`: when he sent that message. */
  "voice.quick": { args: { managerId: string; text: string; ownerAt?: number; ifSilent?: true }; result: SpeakResult };
  /** The owner's press on an answer in his page: its `parts` are read in order as one reply, each clip with its part's `id` as `msgId`.
   *  It stops what any manager's voice was reading, works with voice replies off and in quiet hours, and answers at once. */
  "voice.read": { args: { managerId: string; parts: { id: string; text: string }[] }; result: SpeakResult };
  /** Reads (no `on`) or switches voice replies; turning on needs the 15-minute window. `soft`, only with `on: false`: the turn that runs
   *  now is still read to its end. */
  "voice.replies": { args: { managerId?: string; scope?: VoiceScope; on?: boolean; soft?: boolean; by?: "owner" | "manager" }; result: RepliesState };
  /** Plays numbered voice samples (of the gender `match` names) where the owner last wrote to `managerId`. */
  "voice.samples": { args: { managerId: string; match?: string }; result: SamplesResult };
  /** Saves `voice` as the manager voice; only a voice the server lists, within the 15-minute window. */
  "voice.use": { args: { managerId: string; voice: string }; result: { voice: string } };
}
