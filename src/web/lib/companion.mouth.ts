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

// The listening ring: the conversation mic's own level reader (conversation.mic.ts), read, never recorded.
let mic: AnalyserNode | null = null;
let micBuf: Float32Array<ArrayBuffer> | null = null;
/** Below this level (RMS) the ring stays still; at MIC_FULL it swells fully. */
export const MIC_GATE = 0.005;
export const MIC_FULL = 0.12;

/** The conversation's mic opened with this level reader. */
export const micTap = (a: AnalyserNode): void => { mic = a; };

/** Mic loudness to ring swell (0 still, 1 full). */
export const ringOf = (level: number): number => (!Number.isFinite(level) || level <= MIC_GATE ? 0 : Math.min(1, (level - MIC_GATE) / (MIC_FULL - MIC_GATE)));

/** The ring's swell now, from the open mic (0 when none). */
export function micLevel(): number {
  const a = mic;
  if (!a || typeof a.getFloatTimeDomainData !== "function") return 0;
  if (!micBuf || micBuf.length !== a.fftSize) micBuf = new Float32Array(a.fftSize);
  a.getFloatTimeDomainData(micBuf);
  return ringOf(rms(micBuf));
}

/** Test hook. */
export function resetMouth(): void { current = null; buf = null; mic = null; micBuf = null; }
