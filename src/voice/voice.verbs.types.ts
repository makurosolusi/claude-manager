import type { VoiceStatus } from "./voice.host.ts";

/** Host verbs of the manager voice: status for Settings, a spoken test, and "the owner is at a dashboard tab". */
export const VOICE_VERBS = ["voice.status", "voice.test", "voice.seen", "voice.clip"] as const;

export interface VoiceVerbs {
  "voice.status": { args: Record<string, never>; result: VoiceStatus };
  "voice.test": { args: { where?: "computer" | "browser" | "telegram" }; result: { ok: boolean; ms: number } };
  /** A dashboard tab reports in: `input` (default true) = the owner just used it; `visible && audio` = it can play a clip now. */
  "voice.seen": { args: { visible?: boolean; audio?: boolean; input?: boolean }; result: Record<string, never> };
  /** A clip made for a browser, as base64 mp3; null when it is gone (clips live 10 minutes). */
  "voice.clip": { args: { id: string }; result: string | null };
}
