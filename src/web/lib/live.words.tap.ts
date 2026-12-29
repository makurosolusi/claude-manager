import { createFramer } from "@/lib/vad.probe.ts";

// The microphone as the live transcription wants it: 16-bit mono PCM at 24 kHz in 40 ms frames, cut from the same audio node the
// voice detector reads. Audio is never recorded twice and nothing leaves the page here: live.words.ts decides what is sent.

/** What the host takes (src/speech/speech.live.meter.ts LIVE_RATE). */
export const PCM_RATE = 24_000;
/** Samples per frame: 40 ms. */
export const PCM_FRAME = 960;
const WORKLET = "cm-live-frames";
/** Raw samples per message from the audio thread: about 20 ms, so little is still under way when the mic stops. */
const RAW_FRAME = 1_024;

/** `samples` (-1..1) as 16-bit little-endian PCM. */
export function toPcm16(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const out = new DataView(new ArrayBuffer(samples.length * 2));
  samples.forEach((v, i) => out.setInt16(i * 2, Math.round(Math.max(-1, Math.min(1, v)) * 0x7fff), true));
  return new Uint8Array(out.buffer);
}

/** Samples at `rate` Hz in, PCM frames at 24 kHz out. A mic slower than 24 kHz (a Bluetooth headset) is drawn finer first. */
export function createPcm(rate: number, emit: (pcm: Uint8Array<ArrayBuffer>) => void): { push(s: Float32Array): void; flush(): void } {
  const finer = Math.ceil(PCM_RATE / rate);
  const frame = createFramer(rate * finer, PCM_RATE, PCM_FRAME, (f) => emit(toPcm16(f)));
  let last = 0;
  const push = (s: Float32Array): void => {
    if (finer === 1) return frame(s);
    const out = new Float32Array(s.length * finer);
    s.forEach((v, i) => {
      for (let k = 1; k <= finer; k++) out[i * finer + k - 1] = last + ((v - last) * k) / finer;
      last = v;
    });
    frame(out);
  };
  /** The last, unfinished frame, filled up with silence. */
  return { push, flush: () => push(new Float32Array(Math.ceil((PCM_FRAME / PCM_RATE) * rate))) };
}

const workletSource = (): string => `class LiveFrames extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(${RAW_FRAME}); this.n = 0; }
  process(inputs) {
    const c = inputs[0] && inputs[0][0];
    if (c) for (let i = 0; i < c.length; i++) {
      this.buf[this.n++] = c[i];
      if (this.n === this.buf.length) { this.port.postMessage(this.buf, [this.buf.buffer]); this.buf = new Float32Array(${RAW_FRAME}); this.n = 0; }
    }
    return true;
  }
}
registerProcessor(${JSON.stringify(WORKLET)}, LiveFrames);`;

const added = new WeakMap<BaseAudioContext, Promise<void>>();
function addWorklet(ctx: BaseAudioContext): Promise<void> {
  let p = added.get(ctx);
  if (!p) {
    const url = URL.createObjectURL(new Blob([workletSource()], { type: "text/javascript" }));
    p = ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
    added.set(ctx, p);
  }
  return p;
}

/** Loads what the tap needs into `ctx` ahead of the microphone, so not a word is lost to it. A failure is told again by the tap itself. */
export const warmTap = (ctx: BaseAudioContext): void => {
  if (ctx.audioWorklet) addWorklet(ctx).catch((err: unknown) => console.warn("[mic] the live words' audio reader did not load", err));
};

/** Gets each frame, and when it came if that was earlier than now. */
type OnFrame = (pcm: Uint8Array<ArrayBuffer>, at?: number) => void;
/** Opens the microphone's audio: resolves when frames start coming, or says `since` when they did; `close` gives the last one. Rejects when this browser can't. */
export type Tap = (onFrame: OnFrame) => Promise<{ close(): void; since?: number }>;

/** The tap on `source` (the open mic's node). */
export const tapOf = (source: AudioNode): Tap => async (onFrame) => {
  const ctx = source.context;
  if (typeof AudioWorkletNode === "undefined" || !ctx?.audioWorklet) throw new Error("this browser can't hand over the microphone's audio");
  await addWorklet(ctx);
  const node = new AudioWorkletNode(ctx, WORKLET);
  const pcm = createPcm(ctx.sampleRate, onFrame);
  node.port.onmessage = (e: MessageEvent<Float32Array>) => pcm.push(e.data);
  source.connect(node);
  node.connect(ctx.destination); // silent output: keeps the node pulled by the graph in every browser
  return {
    close() {
      node.port.onmessage = null;
      node.disconnect();
      pcm.flush();
    },
  };
};

const FRAME_MS = (PCM_FRAME / PCM_RATE) * 1000;
/** Audio kept until somebody takes it, at most this long. */
export const EARLY_KEEP_MS = 15_000;

/** Opens `inner` now and keeps its audio until the returned tap is used, which first gets all of it; `drop` when nobody will. */
export function earlyTap(inner: Tap): { tap: Tap; drop(): void } {
  let held: { pcm: Uint8Array<ArrayBuffer>; at: number }[] = [];
  let to: OnFrame | null = null;
  let since = Infinity;
  const open = inner((pcm) => {
    if (to) return to(pcm);
    held.push({ pcm, at: Date.now() });
    if (held.length * FRAME_MS > EARLY_KEEP_MS) { held.shift(); since = held[0]!.at - FRAME_MS; }
  }).then((m) => { since = Date.now(); return m; });
  open.catch(() => {}); // told to whoever takes the tap; without one nobody misses it
  return {
    async tap(onFrame) {
      to = onFrame;
      for (const f of held) onFrame(f.pcm, f.at);
      held = [];
      const m = await open;
      return { close: () => m.close(), since };
    },
    drop() {
      to = () => {};
      held = [];
      open.then((m) => m.close(), () => {}); // it never opened: nothing to close
    },
  };
}
