import type { PresenceFacts } from "./voice.presence.ts";
import type { TurnTiming } from "./voice.timing.ts";

/** One owner notice the voice may speak. `key` dedupes it; `at` is epoch ms. */
export interface VoiceItem {
  key: string;
  kind: "done" | "ask" | "alert";
  /** Name of the manager it comes from. */
  who: string;
  /** Plain text, already redacted by the caller. */
  text: string;
  at: number;
  /** What the "one done per 10 minutes" hold is kept per; `who` when absent. */
  source?: string;
}

export type VoiceRoute = "text" | "computer" | "browser";

/** What the voice uses of Telegram: whether the owner is there, and a voice note he asked for (spoken updates never go to Telegram). */
export interface VoiceTelegram {
  /** Epoch ms of the owner's last Telegram message, or null. */
  ownerActiveAt(): number | null;
  /** Sends masked `text` to the owner as a voice note; null when Telegram took it, else why not. Absent = no notes. */
  speakNote?(text: string): Promise<string | null>;
}
/** A clip made for the dashboard tabs; the host wiring broadcasts it and a tab fetches the mp3 by `id` (`voice.clip`). */
export interface BrowserClip {
  id: string;
  text: string;
  at: number;
  /** The manager whose reply this is, when known: a tab in conversation mode claims clips of its own manager. */
  managerId?: string;
  /** The chat message this clip reads, as the host's events name it. */
  msgId?: string;
  /** A streamed reply: the id shared by all clips of one reply turn, and this clip's order in it (from 0). */
  turn?: string;
  seq?: number;
  /** This turn waits behind the earlier ones of the same manager (T-2345) instead of replacing them. A tab that does not know it replaces them. */
  follows?: true;
  /** A clip or end frame of the quick sentence (`voice.quick`). */
  quick?: true;
  /** The last frame of that turn: no audio (`text` is empty, the id is not a clip); the reply is over. */
  end?: true;
  /** With `end`: the owner cut the reply short (T-877), every tab stops all its speech now. A tab that does not know it ignores it. */
  stop?: true;
}

export interface VoiceStatus {
  /** The engine runs; false only from the stand-in host.voice.ts answers with when it could not start (then `reason` says why). */
  running: boolean;
  reason?: string;
  enabled: boolean;
  token: boolean;
  route: VoiceRoute;
  presence: Pick<PresenceFacts, "hidIdleMs" | "locked" | "mediaAwake">;
  lastSpokenAt: number | null;
  lastError: string | null;
  /** auth, server, network, timeout or format when the speech server failed; null otherwise. */
  lastErrorKind: string | null;
  spokenThisHour: number;
  /** A dashboard tab is open, visible and able to play sound. */
  browser: boolean;
  voices: string[];
  /** Models the server lists (empty when it has no list) and the one speaking uses now (`voice.model`, or the pick for "auto"). */
  models: string[];
  model: string;
  /** How fast the last spoken reply turns were (oldest first, at most 20); missing from older hosts and the stand-in. */
  timing?: TurnTiming[];
}
export type VoiceLang = "id" | "en";

/** Where the owner talks to a manager: its dashboard chat (voice replies can be on there), or the Telegram chat (voice notes, no replies mode). */
export type VoiceScope = "web" | "telegram";
/** `at`: when it was turned on or the owner last wrote in that conversation (the idle switch-off counts from it). */
export interface ReplyMode { on: boolean; at: number; by: "owner" | "manager" }
/** `ready`: a speech key is stored and the address is usable; `why` says what is missing otherwise. */
export interface RepliesState { web: Record<string, ReplyMode>; ready: boolean; why: string | null }
export interface SpeakResult { spoken: boolean; where: "browser" | "computer" | "telegram" | null; why?: string }
export interface VoiceInfo { id: string; gender: "female" | "male" | null; description?: string }
export interface VoiceSample extends VoiceInfo { n: number }
export interface SamplesResult { samples: VoiceSample[]; where: SpeakResult["where"]; why?: string }
/** Host event sent to every tab when voice replies turn on or off (`reason: "idle"` = switched off after a quiet stretch). */
export interface VoiceModeEvent { type: "voiceMode"; id: string; managerId: string | null; scope: VoiceScope; on: boolean; ready: boolean; at: number; reason?: "idle" }
