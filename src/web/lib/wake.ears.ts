import { rmsOf, type Hear } from "@/lib/conversation.vad.ts";
import { framesOf } from "@/lib/vad.probe.ts";
import { loadVad, vadFailed, VAD_FRAME, VAD_RATE, type SpeechModel, type VadLoader } from "@/lib/vad.silero.ts";

// The ears of the call "hai manager" (T-2760): one open microphone, cut into frames off the main thread, each with its level and the
// probability that it is speech. The sound stays in this tab's memory, and only as long as the listener needs it (createRing).

/** One frame of sound in milliseconds. */
export const FRAME_MS = (VAD_FRAME / VAD_RATE) * 1000;
export const EARS = {
  /** A level under this is an empty room: after QUIET_FRAMES of it the model rests, which keeps the computer cool. */
  ROOM_LEVEL: 0.003,
  QUIET_FRAMES: 31,
  /** With this many frames waiting for the model the next ones go by their level alone: a busy tab must not fall behind. */
  MAX_BACKLOG: 12,
} as const;

/** The last frames, by their number since the start. It holds only what is not forgotten yet. */
export function createRing() {
  let frames: { samples: Float32Array; h: Hear }[] = [];
  let first = 0;
  return {
    push(samples: Float32Array, h: Hear): void { frames.push({ samples, h }); },
    /** Drops everything before frame `n`. */
    forget(n: number): void { if (n > first) { frames = frames.slice(n - first); first = n; } },
    /** The sound of the frames `from` up to `to` in one piece (what is forgotten is missing). */
    cut(from: number, to: number): Float32Array {
      const part = frames.slice(Math.max(0, from - first), Math.max(0, to - first));
      const out = new Float32Array(part.reduce((n, f) => n + f.samples.length, 0));
      let at = 0;
      for (const f of part) { out.set(f.samples, at); at += f.samples.length; }
      return out;
    },
    hear: (n: number): Hear | undefined => frames[n - first]?.h,
    size: (): number => frames.length,
  };
}

/** Scores frames in order and hands each on with what was heard. No model (still loading, or it failed): the level decides. */
export function createScorer(frame: (samples: Float32Array, h: Hear) => void) {
  let model: SpeechModel | null = null;
  let quiet = 0, backlog = 0;
  let line: Promise<void> = Promise.resolve();
  return {
    use(m: SpeechModel): void { model = m; },
    push(samples: Float32Array): void {
      const rms = rmsOf(samples);
      quiet = rms < EARS.ROOM_LEVEL ? quiet + 1 : 0;
      const m = quiet > EARS.QUIET_FRAMES || backlog >= EARS.MAX_BACKLOG ? null : model;
      const known = model && quiet > EARS.QUIET_FRAMES ? 0 : null;
      if (!m && !backlog) return frame(samples, { rms, prob: known });
      backlog++;
      const score = m ? m.prob(samples).catch((err: unknown) => { model = null; vadFailed(err); return null; }) : Promise.resolve(known);
      line = line.then(() => score).then((prob) => { backlog--; frame(samples, { rms, prob }); });
    },
  };
}

/** Listens to `stream` on `ctx` until the returned function is called, which also closes the microphone. `gone`: it was unplugged or
 *  the system took it away. */
export async function openEars(ctx: AudioContext, stream: MediaStream, d: { frame: (samples: Float32Array, h: Hear) => void; gone: () => void; loader?: VadLoader }): Promise<() => void> {
  let open = true;
  let unframe: (() => void) | null = null;
  const track = stream.getAudioTracks()[0];
  const ended = () => { if (open) d.gone(); };
  const close = () => {
    open = false;
    track?.removeEventListener("ended", ended);
    unframe?.();
    stream.getTracks().forEach((t) => t.stop());
  };
  const scorer = createScorer((s, h) => { if (open) d.frame(s, h); });
  try {
    track?.addEventListener("ended", ended);
    unframe = await framesOf(ctx, ctx.createMediaStreamSource(stream), (f) => scorer.push(f));
  } catch (err) {
    close();
    throw err;
  }
  void loadVad(d.loader).then((make) => { if (make) scorer.use(make()); }).catch(vadFailed);
  return close;
}
