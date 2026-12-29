import type { VoiceTestResult, VoiceTestWhere } from "./voice.explicit.ts";
import type { VoiceStatus } from "./voice.host.ts";
import type { RepliesState, SamplesResult, SpeakResult, VoiceScope } from "./voice.types.ts";

/**
 * Host verbs of the manager voice: status for Settings, a spoken test, a voice preview, "the owner is at a dashboard tab",
 * and speech on request (speak now, voice replies on/off, numbered samples, pick a voice).
 */
export const VOICE_VERBS = ["voice.status", "voice.test", "voice.preview", "voice.seen", "voice.clip", "voice.stop", "voice.speak", "voice.replies", "voice.samples", "voice.use"] as const;

export interface VoiceVerbs {
  "voice.status": { args: Record<string, never>; result: VoiceStatus };
  /** `here`: the answer carries a clip `id` for the asking tab to play. */
  "voice.test": { args: { where?: VoiceTestWhere }; result: VoiceTestResult };
  /** A short sample of one voice as a clip `id`; not counted toward the hourly cap. */
  "voice.preview": { args: { voice: string }; result: VoiceTestResult };
  /** A dashboard tab reports in: `input` (default true) = the owner just used it; `visible && audio` = it can play a clip now.
   *  `page`, `talk` (a conversation holds the clips) and `gone` (the page closes) pick the one page that reads a reply (voice.page.ts). */
  "voice.seen": { args: { visible?: boolean; audio?: boolean; input?: boolean; page?: string; talk?: boolean; gone?: boolean }; result: Record<string, never> };
  /** A clip made for a browser, as base64 mp3; null when it is gone (clips live 10 minutes) or another `page` reads that reply. */
  "voice.clip": { args: { id: string; page?: string }; result: string | null };
  /** The owner cut a spoken reply short in a tab (T-877): the rest of it is not made, this computer's player stops and every tab gets a
   *  stop frame. `stopped`: a reply was still being read out. */
  "voice.stop": { args: Record<string, never>; result: { stopped: boolean } };
  /** Speaks `text` now where the owner last wrote to `managerId`; only while he wrote to it in the last 15 minutes. */
  "voice.speak": { args: { managerId: string; text: string; webOnly?: boolean }; result: SpeakResult };
  /** Reads (no `on`) or switches voice replies; turning on needs the 15-minute window. */
  "voice.replies": { args: { managerId?: string; scope?: VoiceScope; on?: boolean; by?: "owner" | "manager" }; result: RepliesState };
  /** Plays numbered voice samples (of the gender `match` names) where the owner last wrote to `managerId`. */
  "voice.samples": { args: { managerId: string; match?: string }; result: SamplesResult };
  /** Saves `voice` as the manager voice; only a voice the server lists, within the 15-minute window. */
  "voice.use": { args: { managerId: string; voice: string }; result: { voice: string } };
}
