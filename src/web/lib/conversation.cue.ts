// The conversation mic's "your turn" tone: a short soft sine made with Web Audio (no audio file), played on the conversation's own
// AudioContext (the one unlocked in the start click) before the mic opens, so the tone is never recorded or taken for speech.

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

/** The "sent" tone: two quick soft notes going down, clearly not the "your turn" ting. */
export const SENT_CUE = { hz: [660, 520], noteMs: 70, fadeMs: 10, gain: 0.15 } as const;

/** Schedules one soft sine of `hz` that starts at `at` (context clock, seconds) and lasts `ms`. */
function tone(ctx: AudioContext, hz: number, at: number, ms: number, fadeMs: number, peak: number): void {
  const end = at + ms / 1000;
  const fade = fadeMs / 1000;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.value = hz;
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(peak, at + fade);
  gain.gain.setValueAtTime(peak, end - fade);
  gain.gain.linearRampToValueAtTime(0, end);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(at);
  osc.stop(end);
}

/** Plays the "sent" tone (the owner's words are on their way); not awaited, the mic is already closed. */
export function playSentCue(ctx: AudioContext): void {
  if (typeof ctx.createOscillator !== "function") return;
  try {
    const t = ctx.currentTime;
    SENT_CUE.hz.forEach((hz, i) => tone(ctx, hz, t + (i * SENT_CUE.noteMs) / 1000, SENT_CUE.noteMs, SENT_CUE.fadeMs, SENT_CUE.gain));
  } catch (err) {
    console.warn(`conversation: the sent tone could not play: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Plays the tone; resolves once it has ended. Resolves at once when this AudioContext can't make one. */
export function playCue(ctx: AudioContext): Promise<void> {
  if (typeof ctx.createOscillator !== "function") return Promise.resolve();
  try {
    tone(ctx, CUE.hz, ctx.currentTime, CUE.ms, CUE.fadeMs, CUE.gain);
  } catch (err) {
    console.warn(`conversation: the turn tone could not play: ${err instanceof Error ? err.message : String(err)}`);
    return Promise.resolve();
  }
  return new Promise((resolve) => setTimeout(resolve, CUE.waitMs));
}
