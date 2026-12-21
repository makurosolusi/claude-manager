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

/** Plays the tone; resolves once it has ended. Resolves at once when this AudioContext can't make one. */
export function playCue(ctx: AudioContext): Promise<void> {
  if (typeof ctx.createOscillator !== "function") return Promise.resolve();
  try {
    const t = ctx.currentTime;
    const end = t + CUE.ms / 1000;
    const fade = CUE.fadeMs / 1000;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = CUE.hz;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(CUE.gain, t + fade);
    gain.gain.setValueAtTime(CUE.gain, end - fade);
    gain.gain.linearRampToValueAtTime(0, end);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t);
    osc.stop(end);
  } catch (err) {
    console.warn(`conversation: the turn tone could not play: ${err instanceof Error ? err.message : String(err)}`);
    return Promise.resolve();
  }
  return new Promise((resolve) => setTimeout(resolve, CUE.waitMs));
}
