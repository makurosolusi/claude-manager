import { getJson } from "@/lib/api.client.ts";
import { CONFIG_PATH, type ConfigView } from "@/lib/settings.client.ts";
import { hearOf, thresholdOf, type Hear } from "@/lib/conversation.vad.ts";

// Talking over a spoken reply (T-877, docs/research/full-duplex-barge-in-2026.md section 5). While a reply plays the mic stays open with
// the browser's echo cancellation; a stricter speech check plus an echo gate (the mic must be clearly louder than our own playback) finds
// the owner's voice. Two stages: a trigger ducks the reply at once, more speech confirms and cuts it; no confirmation restores the volume.
// A transcript that is mostly the words being spoken is our own echo and is dropped. Pure apart from the setting's reader.

export const BARGE = {
  /** The speech level while a reply plays is this many times the normal threshold (the room is louder, and echo leaks). */
  LEVEL_TIMES: 2,
  /** The speech probability (neural VAD, T-886) that counts while a reply plays: stricter than CONV.PROB_ON, as echo leaks. */
  PROB: 0.8,
  /** The mic must be this many times louder than our own playback, else the frame is echo. */
  ECHO_TIMES: 1.5,
  /** Continuous speech this long ducks the reply. */
  TRIGGER_MS: 500,
  /** Speech this long more after the duck cuts the reply. */
  CONFIRM_MS: 300,
  /** No confirmation this long after the duck: the volume comes back and the reply goes on. */
  GIVE_UP_MS: 1500,
  /** A quiet gap this short does not break a stretch of speech (breaths between syllables). */
  GAP_MS: 150,
  /** The reply's volume while ducked. */
  DUCK: 0.2,
  /** The recording restarts this often while no speech is heard, so the clip keeps at most this much before his first word. */
  ROLL_MS: 2000,
  /** A transcript whose words are at least this share of the words being spoken is echo. */
  ECHO_SHARE: 0.7,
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

/** One mic reading counts as the owner's speech: a speech probability of at least BARGE.PROB (above the stricter level when the neural
 *  model is not running), and the mic clearly louder than the reply playing now (the echo gate, a second check). */
export function ownerSpeech(mic: number | Hear, play: number, floor: number | null): boolean {
  const h = hearOf(mic);
  const voice = h.prob !== null ? h.prob >= BARGE.PROB : h.rms >= thresholdOf(floor) * BARGE.LEVEL_TIMES;
  return voice && h.rms > play * BARGE.ECHO_TIMES;
}

/** "duck": lower the reply now; "restore": back to full volume; "cut": stop the reply and listen; "none": nothing changes. */
export type BargeStep = "none" | "duck" | "restore" | "cut";

/** The two-stage detector for one playing reply; `feed` gets each tick's mic and playback level and the time (ms). */
export function createBargeIn() {
  let run: number | null = null; // start of the current stretch of speech
  let lastLoud = 0;
  let duckAt: number | null = null;
  let confirm: number | null = null; // start of the speech after the duck
  return {
    feed(mic: number | Hear, play: number, floor: number | null, t: number): BargeStep {
      const loud = ownerSpeech(mic, play, floor);
      if (loud) lastLoud = t;
      const gap = !loud && t - lastLoud > BARGE.GAP_MS;
      if (duckAt === null) {
        if (gap) run = null;
        else if (loud) run ??= t;
        if (run === null || !loud || t - run < BARGE.TRIGGER_MS) return "none"; // only a frame of his voice ducks
        duckAt = t;
        confirm = null;
        return "duck";
      }
      if (gap) confirm = null;
      else if (loud) confirm ??= t;
      if (loud && confirm !== null && t - confirm >= BARGE.CONFIRM_MS) { duckAt = confirm = run = null; return "cut"; }
      if (t - duckAt >= BARGE.GIVE_UP_MS) { duckAt = confirm = run = null; return "restore"; }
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
