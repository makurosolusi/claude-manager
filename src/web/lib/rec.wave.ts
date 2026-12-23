import { rms } from "./companion.mouth.ts";

// How loud the recorder's microphone was in the last 20 seconds, for the live wave (recording.wave.tsx). It only reads the analyser that
// rec.browser.ts hangs on the stream; the recorder has its own way to the same stream, so nothing here can change what is recorded.
// It samples only while a wave is on screen, on animation frames, which a hidden tab does not get.

/** One stored level covers this much time. */
export const TICK_MS = 50;
/** 20 seconds. */
export const KEPT = 400;
/** Silence this long is worth a warning. */
export const QUIET_MS = 8000;
/** A gap up to this is a late frame; a longer one is time nobody listened. */
const LATE_TICKS = 6;
/** Samples per read: 43 ms at 48 kHz, more than the time between two frames. */
const FFT_SIZE = 2048;
/** About 30 reads a second: smooth, at half the cost of every frame. */
const FRAME_MS = 32;
/** The range of the bars in decibels: below is silence (also a room's hiss after noise suppression), above is a full bar. */
const FLOOR_DB = -58;
const FULL_DB = -12;

/** Loudness of `samples` from 0 (silent) to 1 (loud), on a decibel scale like ears have. */
export function levelOf(samples: Float32Array): number {
  const db = 20 * Math.log10(rms(samples) || 1e-9);
  return Math.min(1, Math.max(0, (db - FLOOR_DB) / (FULL_DB - FLOOR_DB)));
}

export const quietAfter = (lastSoundAt: number, now: number): boolean => now - lastSoundAt >= QUIET_MS;

/** The levels of the last 20 seconds. */
export function createHistory() {
  const kept = new Float32Array(KEPT);
  let head = -1;
  const slot = (tick: number) => tick % KEPT;
  return {
    push(now: number, level: number): void {
      const tick = Math.floor(now / TICK_MS);
      if (tick === head) { kept[slot(tick)] = Math.max(kept[slot(tick)]!, level); return; }
      const fill = tick - head <= LATE_TICKS ? level : 0;
      for (let t = Math.max(head + 1, tick - KEPT + 1); t < tick; t++) kept[slot(t)] = fill;
      kept[slot(tick)] = level;
      head = tick;
    },
    /** `count` bars of `per` levels each, the newest last. Which levels share a bar never changes, so a bar keeps its height while it moves. */
    bars(count: number, per: number, now: number): number[] {
      const newest = Math.floor(now / TICK_MS / per);
      return Array.from({ length: count }, (_, i) => {
        const first = (newest - count + 1 + i) * per;
        let loudest = 0;
        for (let t = Math.max(0, first, head - KEPT + 1); t < first + per && t <= head; t++) loudest = Math.max(loudest, kept[slot(t)]!);
        return loudest;
      });
    },
    clear(): void { kept.fill(0); head = -1; },
  };
}

type Paint = (now: number) => void;
let ears: { node: AnalyserNode; samples: Float32Array<ArrayBuffer> } | null = null;
let quiet = false;
let lastSound = 0;
let lastFrame = 0;
let frame = 0;
const painters = new Set<Paint>();
const quietSubs = new Set<() => void>();
export const wave = createHistory();

function setQuiet(on: boolean): void {
  if (quiet === on) return;
  quiet = on;
  quietSubs.forEach((f) => f());
}

function run(now: number): void {
  frame = 0;
  if (now - lastFrame >= FRAME_MS) {
    const running = ears?.node.context.state === "running";
    if (ears && running) {
      ears.node.getFloatTimeDomainData(ears.samples);
      const level = levelOf(ears.samples);
      wave.push(now, level);
      // Time without frames (a hidden tab) or without a running microphone says nothing about silence.
      if (level > 0 || now - lastFrame > LATE_TICKS * TICK_MS) lastSound = now;
    } else lastSound = now;
    lastFrame = now;
    setQuiet(quietAfter(lastSound, now));
    painters.forEach((paint) => paint(now));
  }
  next();
}
/** Frames run only while there is something to hear and somebody to show it to. */
function next(): void {
  if (ears && painters.size && !frame) frame = requestAnimationFrame(run);
}

/** Lets the wave hear `source`, read only. Returns how to stop. */
export function hear(source: AudioNode): () => void {
  const node = new AnalyserNode(source.context, { fftSize: FFT_SIZE });
  source.connect(node);
  const mine = { node, samples: new Float32Array(FFT_SIZE) };
  ears = mine;
  lastSound = performance.now();
  next();
  return () => {
    node.disconnect();
    if (ears !== mine) return;
    ears = null;
    wave.clear();
    setQuiet(false);
    painters.forEach((paint) => paint(performance.now())); // flat, once
  };
}

/** Calls `paint` for each new picture of the wave, and once now. Returns how to stop. */
export function watchWave(paint: Paint): () => void {
  painters.add(paint);
  if (painters.size === 1) lastSound = performance.now(); // nobody listened until now
  paint(performance.now());
  next();
  return () => { painters.delete(paint); if (!painters.size) setQuiet(false); };
}

/** True after some seconds without any sound, for useSyncExternalStore. */
export const quietNow = (): boolean => quiet;
export const subscribeQuiet = (f: () => void): (() => void) => { quietSubs.add(f); return () => { quietSubs.delete(f); }; };
