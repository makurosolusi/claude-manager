import { CONV, rmsOf } from "@/lib/conversation.vad.ts";
import { clipEnded, clipStarted } from "@/lib/subtitle.store.ts";
import { mouthTap } from "@/lib/companion.mouth.ts";

/** A clip playing: `stop` ends it without calling `done`; `pause` does the same and returns where it was, in seconds into the clip (to
 *  play on from there, T-877); `volume` sets its loudness (1 full, 0.2 ducked while the owner may be talking). `hold` keeps the clip where
 *  it is, still playing for everyone else (its mark stays), until `go` (the owner's Pause and Go on, T-1141). */
export interface Playing { stop: () => void; pause: () => number; volume: (v: number) => void; hold: () => void; go: () => void }

/**
 * Plays one decoded reply through the conversation's AudioContext, from `from` seconds into it. The context is resumed first (iOS can
 * hold it after the mic opened or a call came in), and a watchdog of the clip's remaining length plus `CONV.PLAY_GRACE_MS` calls `done`
 * if the browser never reports the end, so the conversation never sticks on "Speaking…". `done` runs at most once. `id` (the clip's)
 * drives the mark on the message (subtitle.store.ts) on the context's clock. The sound goes through a gain (for ducking, T-877) and the
 * companion's mouth analyser to the speakers.
 */
export function playClip(ctx: AudioContext, audio: AudioBuffer, done: () => void, id = "", from = 0): Playing {
  let over = false;
  let src: AudioBufferSourceNode | null = null;
  let t0: number | null = null; // the context's time when the source started
  let base = from; // where in the clip that source started
  let run = 0; // one per start and hold: a start overtaken by a hold does nothing
  let holding = false;
  let dog: ReturnType<typeof setTimeout> | undefined;
  let level = 1;
  const gain = typeof ctx.createGain === "function" ? ctx.createGain() : null;
  const silence = () => {
    clearTimeout(dog);
    if (src) { src.onended = null; src.stop(); }
    src = null;
  };
  const finish = (report: boolean) => {
    if (over) return;
    over = true;
    clipEnded(id);
    silence();
    if (report) done();
  };
  const at = (): number => {
    const x = t0 === null ? base : base + ctx.currentTime - t0;
    return Number.isFinite(x) ? Math.min(Math.max(0, x), audio.duration) : base;
  };
  const begin = () => {
    const my = ++run;
    dog = setTimeout(() => finish(true), Math.max(0, audio.duration - base) * 1000 + CONV.PLAY_GRACE_MS);
    void ctx.resume()
      .catch((err: unknown) => console.warn(`conversation: the audio could not resume: ${(err as Error)?.message ?? String(err)}`))
      .then(() => {
        if (over || my !== run) return;
        const s = ctx.createBufferSource();
        s.buffer = audio;
        if (gain) { gain.gain.value = level; gain.connect(mouthTap(ctx)); s.connect(gain); }
        else s.connect(mouthTap(ctx)); // through the companion's mouth analyser to the speakers
        s.onended = () => finish(true);
        src = s;
        s.start(0, base);
        t0 = ctx.currentTime;
        clipStarted(id, audio.duration, at); // after a hold the line is there already: then this does nothing
      });
  };
  begin();
  return {
    stop: () => finish(false),
    pause: () => { const x = at(); finish(false); return x; },
    volume: (v) => { level = v; if (gain) gain.gain.value = v; },
    hold: () => { if (over || holding) return; holding = true; run++; base = at(); t0 = null; silence(); },
    go: () => { if (over || !holding) return; holding = false; begin(); },
  };
}

let playBuf: Float32Array<ArrayBuffer> | null = null;
/** The level (RMS) of the reply playing on `ctx` now, as it leaves for the speakers (0 when nothing can be read): the echo gate's measure. */
export function playLevel(ctx: AudioContext): number {
  const a = mouthTap(ctx) as Partial<AnalyserNode>;
  if (typeof a.getFloatTimeDomainData !== "function" || !a.fftSize) return 0;
  if (!playBuf || playBuf.length !== a.fftSize) playBuf = new Float32Array(a.fftSize);
  a.getFloatTimeDomainData(playBuf);
  return rmsOf(playBuf);
}
