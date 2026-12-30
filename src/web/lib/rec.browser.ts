import { useSyncExternalStore } from "react";
import { holdPlainMic, isConversationOn, isPlainMicBusy } from "./conversation.lock.ts";
import { micUnavailable, pickMime } from "./mic.record.ts";
import { recordingState, sendPart, startRecording } from "./rec.client.ts";
import { createRecorder, REC_IDLE, type Listener, type RecEnv, type Recorder, type RecView } from "./rec.recorder.ts";
import { hear } from "./rec.wave.ts";
import { speechProbe } from "./vad.probe.ts";

// The one recorder of this tab (rec.recorder.ts), on the real browser: microphone, Web Lock, wake lock and speech detector.

/** The Web Lock that keeps a second tab of this browser from recording. */
const REC_LOCK = "cm-recording";
/** sessionStorage: the note this tab records, so after a reload it knows at once that the recording was its own. */
const MINE_KEY = "cm.recording.mine";
/** Bits per second by format: Opus is clear at 32 kbps, AAC needs twice that. */
const BITRATE = { webm: 32_000, mp4: 64_000 } as const;

/** Hears speech with the neural detector; with none, or while it gets no audio, the answer is null. The live wave hears the same stream (rec.wave.ts). */
function listenTo(stream: MediaStream): Listener {
  let deafen = () => {};
  try {
    const ctx = new AudioContext();
    const source = ctx.createMediaStreamSource(stream);
    deafen = hear(source);
    const probe = speechProbe(ctx, source);
    let frames = 0;
    return {
      prob: () => {
        const p = probe.read(), n = probe.stats().frames;
        const fresh = n !== frames;
        frames = n;
        return fresh ? p : null;
      },
      wake: () => { if (ctx.state !== "running") ctx.resume().catch((err: unknown) => console.warn("recording: the speech detector could not resume", err)); },
      close: () => { deafen(); probe.close(); ctx.close().catch((err: unknown) => console.warn("recording: the speech detector did not close", err)); },
    };
  } catch (err) {
    console.warn("recording: speech can't be detected; segments are cut by length only", err);
    return { prob: () => null, wake: () => {}, close: deafen };
  }
}

/** Takes the lock and keeps it until the returned release; null when another tab has it. */
function takeLock(): Promise<(() => void) | null> {
  if (!navigator.locks) return Promise.resolve(() => {}); // the host still refuses a second recording
  return new Promise((resolve, reject) => {
    navigator.locks.request(REC_LOCK, { ifAvailable: true }, (lock) => (lock ? new Promise<void>((release) => resolve(release)) : resolve(null))).catch(reject);
  });
}
/** True when some tab of this browser records. */
export const lockHeld = async (): Promise<boolean> => !!(await navigator.locks?.query())?.held?.some((l) => l.name === REC_LOCK);

/** The note this tab recorded before it was reloaded, or null. */
export function rememberedNote(): string | null {
  try { return sessionStorage.getItem(MINE_KEY); } catch { return null; } // storage blocked: the bar then waits for one more look at the host
}

const mimeOf = () => pickMime((t) => MediaRecorder.isTypeSupported(t));
const browserEnv = (): RecEnv => ({
  now: Date.now,
  later: (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); },
  unavailable: () => (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia || !mimeOf() ? micUnavailable() : null),
  openMic: () => navigator.mediaDevices.getUserMedia({ audio: true }),
  recorder: (stream) => { const mimeType = mimeOf(); return new MediaRecorder(stream, { mimeType, audioBitsPerSecond: mimeType.includes("mp4") ? BITRATE.mp4 : BITRATE.webm }); },
  listen: listenTo,
  lock: takeLock,
  awake: async () => (await navigator.wakeLock?.request("screen")) ?? null,
  micBusy: () => isConversationOn() || isPlainMicBusy(),
  holdMic: () => holdPlainMic("note"),
  visible: () => document.visibilityState === "visible",
  window, document,
  remember: (note) => {
    try { if (note) sessionStorage.setItem(MINE_KEY, note); else sessionStorage.removeItem(MINE_KEY); } catch { /* storage blocked: see rememberedNote */ }
  },
  start: startRecording,
  part: sendPart,
  act: recordingState,
});

let shared: Recorder | null = null;
/** The recorder of this tab. */
export const recorder = (): Recorder => (shared ??= createRecorder(browserEnv()));
/** What the recorder of this tab does now. */
export const useRecorder = (): RecView => useSyncExternalStore((f) => recorder().subscribe(f), () => recorder().snapshot(), () => REC_IDLE);
