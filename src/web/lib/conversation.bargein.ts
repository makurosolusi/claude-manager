import { getJson } from "@/lib/api.client.ts";
import { CONFIG_PATH, type ConfigView } from "@/lib/settings.client.ts";
import { hearOf, thresholdOf, type Hear } from "@/lib/conversation.vad.ts";

// Talking over a spoken reply (T-877, docs/plans/barge-in-root-t877.md section 2). While a reply plays the mic stays open with the
// browser's echo cancellation, and the reply is its far-end reference (conversation.out.ts). A stricter speech check finds a voice;
// duck-and-see then tells the owner from our own echo: the reply is ducked, echo falls with it, his voice does not. Speech that keeps its
// level through the duck pauses the reply; no confirmation restores the volume. A transcript that is empty or mostly the words being
// spoken is a false interruption, and the loop resumes the reply (conversation.loop.ts). Pure apart from the setting's reader.

/** The talk-over thresholds, to be set from the owner's Talk-over test numbers (talkover.check.ts). */
export const BARGE = {
  /** The speech level while a reply plays is this many times the normal threshold (only when the neural model is not running). */
  LEVEL_TIMES: 2,
  /** The speech probability (neural VAD, T-886) that counts while a reply plays: stricter than CONV.PROB_ON, as echo leaks. */
  PROB: 0.6,
  /** Speech held this long ducks the reply. */
  TRIGGER_MS: 250,
  /** Speech held this long after the duck, at its level from before the duck, pauses the reply. */
  CONFIRM_MS: 400,
  /** No confirmation this long after the duck: the volume comes back and the reply goes on. */
  GIVE_UP_MS: 1200,
  /** After the duck the mic must stay at this share of its level before it: echo falls with the duck, his voice does not. */
  DROP: 0.5,
  /** A quiet gap this short does not break a stretch of speech (breaths between syllables). */
  GAP_MS: 150,
  /** The reply's volume while ducked (about -14 dB). */
  DUCK: 0.2,
  /** The recording restarts this often while no speech is heard, so the clip keeps at most this much before his first word. */
  ROLL_MS: 2000,
  /** A transcript whose words are at least this share of the words being spoken is echo. */
  ECHO_SHARE: 0.7,
  /** The reply counts as sounding from this level (the Talk-over test's echo measure). */
  PLAY_MIN: 0.01,
  /** A paused reply that resumes starts this many seconds before where it stopped, so the cut word is heard again. */
  RESUME_BACK_S: 0.3,
} as const;

/** The line the next message carries after the owner talked over (or stopped) a spoken reply. */
export const INTERRUPT_MARK = "[Owner interrupted your spoken reply]";
export const BARGE_KEY = "speech.bargeIn";

/** The setting from config rows: anything but an explicit false is on. */
export const bargeInOf = (rows: readonly { key: string; value: unknown }[]): boolean => rows.find((r) => r.key === BARGE_KEY)?.value !== false;

const TTL_MS = 10_000;
let cached: { at: number; on: boolean } | null = null;
/** Forget the answer (a test starts, or the switch was just changed). */
export const resetBargeIn = (): void => { cached = null; };

/** The saved "Interrupt by talking" switch; on when it can't be read. */
export async function loadBargeIn(now: number = Date.now()): Promise<boolean> {
  if (cached && now - cached.at < TTL_MS) return cached.on;
  try {
    cached = { at: now, on: bargeInOf((await getJson<ConfigView>(CONFIG_PATH)).settings) };
  } catch (err) {
    console.warn(`conversation: the interrupt-by-talking setting could not be read, using on: ${err instanceof Error ? err.message : String(err)}`);
    cached = { at: now - TTL_MS + 1000, on: true }; // asked again in a second
  }
  return cached.on;
}

/** One mic reading counts as a voice while a reply plays: a speech probability of at least BARGE.PROB, or, when the neural model is
 *  not running, a level above the stricter threshold. Whether it is the owner or our echo is decided by the duck (createBargeIn). */
export function ownerSpeech(mic: number | Hear, floor: number | null): boolean {
  const h = hearOf(mic);
  return h.prob !== null ? h.prob >= BARGE.PROB : h.rms >= thresholdOf(floor) * BARGE.LEVEL_TIMES;
}

/** "duck": lower the reply now; "restore": back to full volume; "cut": pause the reply and listen; "none": nothing changes. */
export type BargeStep = "none" | "duck" | "restore" | "cut";

/** The duck-and-see detector for one playing reply. `feed` gets each tick's mic reading, the reply's level (kept for the callers'
 *  traces; the duck is the echo check), the room's noise floor and the time (ms). */
export function createBargeIn() {
  let run: number | null = null; // start of the current stretch of speech
  let lastLoud = 0;
  let sum = 0, n = 0; // the mic level over that stretch: the "before" of duck-and-see
  let duckAt: number | null = null;
  let before = 0;
  let confirm: number | null = null; // start of the speech after the duck that kept its level
  let lastKept = 0;
  const reset = () => { duckAt = confirm = run = null; sum = n = 0; };
  return {
    feed(mic: number | Hear, _play: number, floor: number | null, t: number): BargeStep {
      const h = hearOf(mic);
      const loud = ownerSpeech(h, floor);
      if (duckAt === null) {
        if (loud) { lastLoud = t; run ??= t; sum += h.rms; n++; }
        else if (t - lastLoud > BARGE.GAP_MS) { run = null; sum = n = 0; }
        if (run === null || !loud || t - run < BARGE.TRIGGER_MS) return "none"; // only a frame of his voice ducks
        duckAt = t;
        before = sum / n;
        confirm = null;
        return "duck";
      }
      const kept = loud && h.rms >= before * BARGE.DROP; // his voice keeps its level; our echo fell with the duck
      if (kept) { lastKept = t; confirm ??= t; }
      else if (t - lastKept > BARGE.GAP_MS) confirm = null;
      if (kept && confirm !== null && t - confirm >= BARGE.CONFIRM_MS) { reset(); return "cut"; }
      if (t - duckAt >= BARGE.GIVE_UP_MS) { reset(); return "restore"; }
      return "none";
    },
    /** No speech is being followed: the recording may roll over. */
    idle: () => run === null && duckAt === null,
  };
}

const wordsOf = (text: string): string[] => text.toLowerCase().replace(/[’']/g, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** True when the transcript is mostly the words of the reply being spoken (our own echo, not the owner). */
export function echoOf(transcript: string, spoken: string): boolean {
  const heard = wordsOf(transcript);
  if (!heard.length) return false;
  const said = new Set(wordsOf(spoken));
  if (!said.size) return false;
  return heard.filter((w) => said.has(w)).length / heard.length >= BARGE.ECHO_SHARE;
}

/** The key that stops a reply being spoken: Space (outside a text field or a button) or Esc. */
export function interruptKey(e: Pick<KeyboardEvent, "key" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey" | "isComposing">, target: EventTarget | null): boolean {
  if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return false;
  if (e.key === "Escape") return true;
  if (e.key !== " " || e.shiftKey) return false;
  const el = target as { closest?: (s: string) => unknown } | null;
  return !el?.closest?.("input, textarea, select, button, a, [contenteditable=''], [contenteditable='true'], [role='button'], [role='menuitem']");
}
