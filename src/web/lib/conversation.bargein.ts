import { getJson } from "@/lib/api.client.ts";
import { CONFIG_PATH, type ConfigView } from "@/lib/settings.client.ts";
import { addClear, CONV, hearOf, thresholdOf, type Hear } from "@/lib/conversation.vad.ts";

// Talking over a spoken reply (T-877, docs/plans/barge-in-root-t877.md section 2). While a reply plays the mic stays open with the
// browser's echo cancellation, and the reply is its far-end reference (conversation.out.ts). A stricter speech check finds a voice;
// duck-and-see then tells a voice in the room from our own echo: the reply is ducked, echo falls with it, a voice does not. Speech that
// adds up to CONFIRM_MS within the ducked window (gaps between words allowed) at a level that did not fall with the duck pauses the reply
// at once (the step "cut"), with no wait for the transcript, which then says whether the reply stays cut or plays on
// (conversation.barge.loop.ts); brief speech, or speech that fell with the duck (echo), restores the volume. Pure apart from the
// setting's reader. Why the level is judged over the window: docs/plans/barge-in-root-t877.md "Revision".

/** The talk-over thresholds, in one place (the owner's Talk-over test numbers, talkover.check.ts, tune them). */
export const BARGE = {
  /** The speech level while a reply plays is this many times the normal threshold (only when the neural model is not running). */
  LEVEL_TIMES: 2,
  /** The speech probability (neural VAD, T-886) that ducks a reply: stricter than CONV.PROB_ON, as echo leaks. */
  PROB: 0.6,
  /** The speech probability that counts as his voice once the reply is ducked (its echo is a fifth as loud then). */
  SUSTAIN_PROB: 0.5,
  /** Speech held this long ducks the reply. */
  TRIGGER_MS: 250,
  /** Speech adding up to this long within the ducked window (short gaps allowed) pauses the reply; less is a cough, a click or "hm". */
  CONFIRM_MS: 400,
  /** The ducked window: no pause this long after the duck and the volume comes back. */
  GIVE_UP_MS: 800,
  /** The mean level of his speech after the duck must be at least this share of its mean before it: echo falls with the duck. */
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
  /** Live words work but none came for what paused the reply: this much quiet ends the turn, as no sentence is waited for. */
  NO_WORDS_QUIET_MS: 1200,
  /** The same while the sound goes on (a ringtone, music): live words come about 1.5 s after speech begins, so this is late enough. */
  NO_WORDS_MS: 4000,
  /** Each time a turn that paused a reply gets this much longer its words so far are judged: a TV must not keep the reply silent. */
  HOLD_MAX_MS: 20_000,
  /** The sound that paused a reply and still went on when it resumed pauses it again only after this much quiet: then it is a new one.
   *  One step for each time this reply was paused for nothing; the last one stays. */
  AGAIN_QUIET_MS: [1000, 3000, 5000],
  /** The longest that sound is kept from pausing again, so his own voice over a TV gets through. */
  AGAIN_MAX_MS: [10_000, 20_000, 30_000],
  /** While that sound is kept from pausing, speech after less quiet than this belongs to the speech before it ("Jangan", then the rest). */
  STRETCH_GAP_MS: 1500,
  /** Speech this long that ended before it ducked the reply may be a short "Stop." (measured: 130 ms). Needs the neural model. */
  SHORT_MS: 90,
  /** The reply stays ducked at most this long while a brief sound is written down, to see whether it was "stop". */
  STOP_CHECK_MS: 1500,
} as const;

/** The line the next message carries after the owner talked over (or stopped) a spoken reply. */
export const INTERRUPT_MARK = "[Owner interrupted your spoken reply]";
export const BARGE_KEY = "speech.bargeIn";

/** The setting from config rows: anything but an explicit false is on. */
export const bargeInOf = (rows: readonly { key: string; value: unknown }[]): boolean => rows.find((r) => r.key === BARGE_KEY)?.value !== false;

const TTL_MS = 10_000;
/** The newest answer. `seq`: of the request (or save) it came from; on null: it could not be read, and never was. */
let cached: { at: number; on: boolean | null; seq: number } | null = null;
let asked = 0; // one per request and save: the later one wins
let forgot = 0; // answers to requests up to this one are dropped
/** Forget the answer (a test starts). */
export const resetBargeIn = (): void => { cached = null; forgot = ++asked; };
/** The switch was just saved: the next read needs no request. */
export const saveBargeIn = (on: boolean, now: number = Date.now()): void => { cached = { at: now, on, seq: ++asked }; };
/** The newest known value, with no request; null when it was never read. */
export const lastBargeIn = (): boolean | null => cached?.on ?? null;

/** The saved "Interrupt by talking" switch; while it can't be read, the last known value, else on. */
export async function loadBargeIn(now: number = Date.now()): Promise<boolean> {
  if (!cached || now - cached.at >= TTL_MS) {
    const seq = ++asked;
    try {
      const on = bargeInOf((await getJson<ConfigView>(CONFIG_PATH)).settings);
      if (seq > forgot && (!cached || cached.on === null || seq > cached.seq)) cached = { at: now, on, seq };
    } catch (err) {
      console.warn(`conversation: the interrupt-by-talking setting could not be read: ${err instanceof Error ? err.message : String(err)}`);
      const retry = now - TTL_MS + 1000; // asked again in a second
      // A good answer stays as it is; one that is newer than this request also keeps its age.
      if (seq > forgot && (!cached || seq > cached.seq)) cached = cached && cached.on !== null ? { ...cached, at: retry } : { at: retry, on: null, seq };
    }
  }
  return lastBargeIn() ?? true;
}

/** One mic reading counts as a voice while a reply plays: a speech probability of at least BARGE.PROB, or, when the neural model is
 *  not running, a level above the stricter threshold. Whether it is the owner or our echo is decided by the duck (createBargeIn). */
export function ownerSpeech(mic: number | Hear, floor: number | null): boolean {
  const h = hearOf(mic);
  return h.prob !== null ? h.prob >= BARGE.PROB : h.rms >= thresholdOf(floor) * BARGE.LEVEL_TIMES;
}

/** "duck": lower the reply now; "restore": back to full volume; "cut": pause the reply and listen; "short": speech ended before it could
 *  duck; "none": nothing changes. */
export type BargeStep = "none" | "duck" | "restore" | "cut" | "short";

/** Speech during the duck counts at the reply's ducked level: his voice, not echo that sounds like speech (no neural model: the level). */
const sustained = (h: Hear, floor: number | null): boolean =>
  h.prob !== null ? h.prob >= BARGE.SUSTAIN_PROB : h.rms >= thresholdOf(floor) * BARGE.LEVEL_TIMES;

/** What one duck came to, for the `[barge] decision` line: his speech after the duck (ms), its mean probability (null without the
 *  model), the mean level of that speech over the level before the duck, the step and why. `from` and `to`: when his speech began, and its last loud reading; `clear`: its clear voice
 *  since `from` (addClear). `brief`: too little speech to pause the reply. */
export interface BargeDecision { speechMs: number; meanProb: number | null; drop: number | null; step: "cut" | "restore" | "short"; reason: string; from: number; to: number; clear: number | null; brief: boolean }

/** The duck-and-see detector for one playing reply. `feed` gets each tick's mic reading, the reply's level (kept for the callers'
 *  traces; the duck is the echo check), the room's noise floor and the time (ms). After any other step than "duck", `decision()` says why.
 *  `bar`: the sound that paused this reply `bar` times for nothing still goes on, so it only ducks until AGAIN_QUIET_MS of quiet
 *  (AGAIN_MAX_MS); 0: no such sound. `tone`: that sound had no clear voice, so a stretch with clear voice is another one and pauses. */
export function createBargeIn(bar = 0, tone = false) {
  let barred = bar > 0;
  let barredAt: number | null = null; // the first reading
  let voiceAt = 0; // the last reading with that sound in it
  let run: number | null = null; // start of the current stretch of speech
  let lastLoud = 0;
  let voiced = 0; // the speech in that stretch the neural model was sure of
  let clear: number | null = 0; // the clear voice over that stretch and the duck after it
  let sum = 0, n = 0; // the mic level over that stretch: the "before" of duck-and-see
  let duckAt: number | null = null;
  let before = 0;
  let last = 0; // the previous tick, for the time each one stands for
  let speechMs = 0, probSum = 0, probN = 0, rmsSum = 0, rmsN = 0; // his speech after the duck, summed over the gaps between words
  let decided: BargeDecision | null = null;
  const reset = () => { duckAt = run = null; sum = n = voiced = 0; };
  const decide = (step: BargeDecision["step"], reason: string): BargeStep => {
    decided = { speechMs, meanProb: probN ? Number((probSum / probN).toFixed(2)) : null, drop: rmsN && before ? Number((rmsSum / rmsN / before).toFixed(2)) : null,
      step, reason, from: run ?? duckAt ?? last, to: lastLoud, clear, brief: step !== "cut" && speechMs < BARGE.CONFIRM_MS };
    reset();
    return step;
  };
  return {
    feed(mic: number | Hear, _play: number, floor: number | null, t: number): BargeStep {
      const h = hearOf(mic);
      const dt = Math.min(t - last, 2 * CONV.TICK_MS); // a late tick stands for at most two
      last = t;
      if (run === null && duckAt === null) clear = 0;
      clear = addClear(clear, h, dt);
      if (barred) {
        if (barredAt === null) barredAt = voiceAt = t;
        if (sustained(h, floor)) voiceAt = t;
        barred = t - voiceAt < BARGE.AGAIN_QUIET_MS[bar - 1]! && t - barredAt < BARGE.AGAIN_MAX_MS[bar - 1]!;
      }
      if (duckAt === null) {
        const loud = ownerSpeech(h, floor);
        if (loud) { lastLoud = t; run ??= t; sum += h.rms; n++; if (h.prob !== null) voiced += dt; }
        else if (run !== null && t - lastLoud > BARGE.GAP_MS) {
          speechMs = voiced;
          probSum = probN = rmsSum = rmsN = 0;
          if (voiced >= BARGE.SHORT_MS) return decide("short", "speech ended before the duck");
          reset();
        }
        if (run === null || !loud || t - run < BARGE.TRIGGER_MS) return "none"; // only a frame of his voice ducks
        duckAt = t;
        before = sum / n;
        speechMs = probSum = probN = rmsSum = rmsN = 0;
        return "duck";
      }
      if (h.prob !== null) { probSum += h.prob; probN++; }
      if (sustained(h, floor)) { speechMs += dt; rmsSum += h.rms; rmsN++; lastLoud = t; }
      // The level is judged on the mean of his speech, not tick by tick: a 20 ms reading dips between syllables.
      const kept = rmsN > 0 && rmsSum / rmsN >= before * BARGE.DROP;
      const other = !barred || (tone && (clear ?? 0) >= CONV.CLEAR_MS);
      if (speechMs >= BARGE.CONFIRM_MS && kept && other) return decide("cut", "sustained speech through the duck");
      if (t - duckAt < BARGE.GIVE_UP_MS) return "none";
      if (speechMs < BARGE.CONFIRM_MS) return decide("restore", "brief: too little speech after the duck");
      return decide("restore", kept ? "same sound: it paused the reply before" : "echo: the level fell with the duck");
    },
    /** The reply is lowered now. */
    ducked: () => duckAt !== null,
    /** No speech is being followed: the recording may roll over. */
    idle: () => run === null && duckAt === null,
    /** The sound that paused this reply for nothing still only ducks it. */
    barred: () => barred,
    /** What the last speech came to (after a "cut", "restore" or "short"). */
    decision: (): BargeDecision | null => decided,
  };
}

export const wordsOf = (text: string): string[] => text.toLowerCase().replace(/[’']/g, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);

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
