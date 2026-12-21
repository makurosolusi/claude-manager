import { CUE_SETS, cueLength, scheduleCue, type CueChoice, type CueName } from "@/lib/cue.sets.ts";

// The conversation mic's sound cues (cue.sets.ts), played on the conversation's own AudioContext (the one unlocked in the start click).
// A cue that comes before the mic opens is awaited, so it is never recorded or taken for speech.

/** The soft "your turn" ting. */
export const CUE = {
  hz: 880,
  /** Length of the tone. */
  ms: 120,
  /** Fade in and out, so it does not click. */
  fadeMs: 15,
  /** Peak volume (0..1): soft. */
  gain: 0.15,
  /** The mic opens this long after the tone starts: after it has ended. */
  waitMs: 150,
} as const;

/** The soft "sent" tone: two quick notes going down, clearly not the "your turn" ting. */
export const SENT_CUE = { hz: [660, 520], noteMs: 70, fadeMs: 10, gain: 0.15 } as const;

/** Extra wait after a cue's last note, before the mic may open. */
export const CUE_TAIL_MS = CUE.waitMs - CUE.ms;

/** Plays cue `name` in `choice`; resolves once it has ended (at once for "off" or a context that can't make one). */
export function playCueSound(ctx: AudioContext, name: CueName, choice: CueChoice): Promise<void> {
  if (choice === "off" || typeof ctx.createOscillator !== "function") return Promise.resolve();
  const sound = CUE_SETS[choice][name];
  try {
    scheduleCue(ctx, sound);
  } catch (err) {
    console.warn(`conversation: the ${name} tone could not play: ${err instanceof Error ? err.message : String(err)}`);
    return Promise.resolve();
  }
  return new Promise((resolve) => setTimeout(resolve, cueLength(sound) + CUE_TAIL_MS));
}

/** Plays the "sent" tone (the owner's words are on their way); not awaited, the mic is already closed. */
export function playSentCue(ctx: AudioContext, choice: CueChoice = "soft"): void {
  void playCueSound(ctx, "sent", choice);
}

/** Plays the "your turn" tone; resolves once it has ended. */
export const playCue = (ctx: AudioContext, choice: CueChoice = "soft"): Promise<void> => playCueSound(ctx, "turn", choice);
