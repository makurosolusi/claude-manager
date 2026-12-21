import type { VoiceTestResult, VoiceTestWhere } from "./voice.explicit.ts";
import type { VoiceStatus } from "./voice.host.ts";
import type { RepliesState, SamplesResult, SpeakResult, VoiceScope } from "./voice.types.ts";

/**
 * Host verbs of the manager voice: status for Settings, a spoken test, a voice preview, "the owner is at a dashboard tab",
 * and speech on request (speak now, voice replies on/off, numbered samples, pick a voice).
 */
export const VOICE_VERBS = ["voice.status", "voice.test", "voice.preview", "voice.seen", "voice.clip", "voice.speak", "voice.replies", "voice.samples", "voice.use"] as const;

export interface VoiceVerbs {
  "voice.status": { args: Record<string, never>; result: VoiceStatus };
  /** `here`: the answer carries a clip `id` for the asking tab to play. */
  "voice.test": { args: { where?: VoiceTestWhere }; result: VoiceTestResult };
  /** A short sample of one voice as a clip `id`; not counted toward the hourly cap. */
  "voice.preview": { args: { voice: string }; result: VoiceTestResult };
  /** A dashboard tab reports in: `input` (default true) = the owner just used it; `visible && audio` = it can play a clip now. */
  "voice.seen": { args: { visible?: boolean; audio?: boolean; input?: boolean }; result: Record<string, never> };
  /** A clip made for a browser, as base64 mp3; null when it is gone (clips live 10 minutes). */
  "voice.clip": { args: { id: string }; result: string | null };
  /** Speaks `text` now where the owner last wrote to `managerId`; only while he wrote to it in the last 15 minutes. */
  "voice.speak": { args: { managerId: string; text: string }; result: SpeakResult };
  /** Reads (no `on`) or switches voice replies; turning on needs the 15-minute window. */
  "voice.replies": { args: { managerId?: string; scope?: VoiceScope; on?: boolean; by?: "owner" | "manager" }; result: RepliesState };
  /** Plays numbered voice samples (of the gender `match` names) where the owner last wrote to `managerId`. */
  "voice.samples": { args: { managerId: string; match?: string }; result: SamplesResult };
  /** Saves `voice` as the manager voice; only a voice the server lists, within the 15-minute window. */
  "voice.use": { args: { managerId: string; voice: string }; result: { voice: string } };
}
