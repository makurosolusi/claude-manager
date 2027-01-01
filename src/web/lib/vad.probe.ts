import { loadVad, vadFailed, VAD_FRAME, VAD_RATE, type SpeechModel, type VadLoader } from "@/lib/vad.silero.ts";

// The neural detector on one mic (T-886): an AudioWorklet cuts the mic into 512-sample frames at 16 kHz off the main thread, the model
// (vad.silero.ts) scores each frame, and each detector tick reads the highest probability since the last tick. Until the model runs,
// or when it can't, `read()` is null and the detectors use the level (conversation.vad.ts).

/** Frames waiting for the model beyond this are dropped (a busy tab must not fall seconds behind the mic). */
const MAX_BACKLOG = 4;
const WORKLET = "cm-vad-frames";

/** Feeds samples at `rate` Hz in and calls `emit` with each frame of `size` samples at `target` Hz (averaging: a box low-pass).
 *  Self-contained on purpose: the worklet runs its source text in its own scope. */
export function createFramer(rate: number, target: number, size: number, emit: (frame: Float32Array) => void): (input: Float32Array) => void {
  const step = rate / target;
  let pos = 0, sum = 0, count = 0, n = 0;
  let frame = new Float32Array(size);
  return (input) => {
    for (let i = 0; i < input.length; i++) {
      sum += input[i]!;
      count++;
      if (++pos < step) continue;
      pos -= step;
      frame[n++] = sum / count;
      sum = 0;
      count = 0;
      if (n === size) { emit(frame); frame = new Float32Array(size); n = 0; }
    }
  };
}

const workletSource = (): string => `const createFramer = ${createFramer.toString()};
class Frames extends AudioWorkletProcessor {
  constructor() {
    super();
    this.open = true;
    this.port.onmessage = () => { this.open = false; };
    this.push = createFramer(sampleRate, ${VAD_RATE}, ${VAD_FRAME}, (f) => this.port.postMessage(f, [f.buffer]));
  }
  process(inputs) { const c = inputs[0] && inputs[0][0]; if (c) this.push(c); return this.open; }
}
registerProcessor(${JSON.stringify(WORKLET)}, Frames);`;

const added = new WeakMap<BaseAudioContext, Promise<void>>();
/** Adds the framing worklet to `ctx` once. */
function addWorklet(ctx: BaseAudioContext): Promise<void> {
  let p = added.get(ctx);
  if (!p) {
    const url = URL.createObjectURL(new Blob([workletSource()], { type: "text/javascript" }));
    p = ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
    added.set(ctx, p);
  }
  return p;
}

const NO_WORKLET = "this browser has no AudioWorklet";
const canFrame = (ctx: BaseAudioContext): boolean => typeof AudioWorkletNode !== "undefined" && !!ctx.audioWorklet;

/** A level no ear can hear (-120 dB), and not the exact silence the browser looks for. */
const KEPT_LEVEL = 1e-6;
const kept = new WeakSet<BaseAudioContext>();
/** Keeps `ctx` running in real time. After half a minute in which it plays nothing at all Chrome takes the sound card away from it and
 *  runs it by a timer, here at half the speed: half of every word said after a silence was lost (measured, T-2760). */
export function keepClock(ctx: BaseAudioContext): void {
  if (kept.has(ctx) || typeof ctx.createConstantSource !== "function") return;
  kept.add(ctx);
  const sound = ctx.createConstantSource();
  sound.offset.value = KEPT_LEVEL;
  sound.connect(ctx.destination);
  sound.start();
}

/** Gives `frame` each piece of `source` (VAD_FRAME samples at VAD_RATE), also in a hidden tab; the returned function ends it. */
export async function framesOf(ctx: BaseAudioContext, source: AudioNode, frame: (f: Float32Array) => void): Promise<() => void> {
  if (!canFrame(ctx)) throw new Error(NO_WORKLET);
  await addWorklet(ctx);
  keepClock(ctx);
  const node = new AudioWorkletNode(ctx, WORKLET);
  node.port.onmessage = (e: MessageEvent<Float32Array>) => frame(e.data);
  source.connect(node);
  node.connect(ctx.destination); // silent output: keeps the node pulled by the graph in every browser
  return () => {
    node.port.onmessage = null;
    node.port.postMessage("end"); // else the browser runs it as long as `ctx` lives
    node.disconnect();
  };
}

/** Frames that reached the model's queue and how many of them were dropped (T-877: a dropped frame breaks the model's context). */
export interface ProbeStats { frames: number; dropped: number }

/** The speech probabilities of one stream, fed frame by frame. */
export function createProbs(model: SpeechModel) {
  let best: number | null = null, last: number | null = null, backlog = 0, failed = false, frames = 0, dropped = 0;
  return {
    /** Scores one frame (dropped while MAX_BACKLOG frames wait; a model error turns the neural detector off). */
    frame(f: Float32Array): void {
      if (failed) return;
      frames++;
      if (backlog >= MAX_BACKLOG) { dropped++; return; }
      backlog++;
      model.prob(f).then(
        (p) => { backlog--; last = p; best = Math.max(best ?? 0, p); },
        (err: unknown) => { backlog--; failed = true; vadFailed(err); },
      );
    },
    /** The highest probability since the last read (the latest one when no frame came); null before any frame or after an error. */
    read(): number | null {
      const p = failed ? null : best ?? last;
      best = null;
      return p;
    },
    stats: (): ProbeStats => ({ frames, dropped }),
  };
}

export interface Probe { read(): number | null; close(): void; /** The frames so far (none while the model does not run). */ stats(): ProbeStats }

/** The neural detector on `source` (a mic on `ctx`); `read()` is null while it does not run. */
export function speechProbe(ctx: BaseAudioContext, source: AudioNode, loader?: VadLoader): Probe {
  let probs: ReturnType<typeof createProbs> | null = null;
  let unframe: (() => void) | null = null;
  let closed = false;
  void (async () => {
    if (!canFrame(ctx)) throw new Error(NO_WORKLET);
    const make = await loadVad(loader);
    if (!make || closed) return;
    const p = createProbs(make());
    const off = await framesOf(ctx, source, (f) => p.frame(f));
    if (closed) return off();
    unframe = off;
    probs = p;
  })().catch(vadFailed);
  return {
    read: () => probs?.read() ?? null,
    stats: () => probs?.stats() ?? { frames: 0, dropped: 0 },
    close() {
      closed = true;
      probs = null;
      unframe?.();
      unframe = null;
    },
  };
}
