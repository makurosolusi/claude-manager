// The companion's mouth (T-857): an analyser tapped into our own reply playback (conversation.play.ts) and the mapping from its loudness to
// how far the mouth opens. Only the conversation's own audio is read; nothing else in the page is listened to.

/** Below this level (RMS) the mouth stays shut: breath and the tail of a word. */
export const MOUTH_GATE = 0.01;
/** Level above the gate at which the mouth is fully open. */
export const MOUTH_RANGE = 0.18;
/** Share of the old opening kept per frame while closing, so the mouth eases shut instead of snapping. */
export const MOUTH_RELEASE = 0.6;
const FFT = 512;

const taps = new WeakMap<BaseAudioContext, AnalyserNode>();
let current: AnalyserNode | null = null;
let buf: Float32Array<ArrayBuffer> | null = null;

/** The node a reply clip plays into on `ctx`: an analyser passing the sound on to the speakers (the speakers alone when none can be made). */
export function mouthTap(ctx: AudioContext): AudioNode {
  let a = taps.get(ctx);
  if (!a) {
    const made = typeof ctx.createAnalyser === "function" ? ctx.createAnalyser() : null;
    if (!made || typeof made.connect !== "function") return ctx.destination;
    made.fftSize = FFT;
    made.connect(ctx.destination);
    taps.set(ctx, made);
    a = made;
  }
  current = a;
  return a;
}

/** Root mean square of one frame of samples. */
export function rms(frame: ArrayLike<number>): number {
  if (!frame.length) return 0;
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i]! * frame[i]!;
  return Math.sqrt(sum / frame.length);
}

/** Loudness to openness (0 shut, 1 wide): nothing under the gate, then a gentle curve so quiet syllables still move the lips. */
export function mouthOpen(level: number): number {
  if (!Number.isFinite(level) || level <= MOUTH_GATE) return 0;
  return Math.min(1, (level - MOUTH_GATE) / MOUTH_RANGE) ** 0.6;
}

/** Opens at once, closes softly. */
export const smoothMouth = (prev: number, next: number): number => (next >= prev ? next : prev * MOUTH_RELEASE + next * (1 - MOUTH_RELEASE));

/** The mouth's openness now, from the clip playing (0 when none plays). */
export function mouthLevel(): number {
  const a = current;
  if (!a || typeof a.getFloatTimeDomainData !== "function") return 0;
  if (!buf || buf.length !== a.fftSize) buf = new Float32Array(a.fftSize);
  a.getFloatTimeDomainData(buf);
  return mouthOpen(rms(buf));
}

/** Test hook. */
export function resetMouth(): void { current = null; buf = null; }
