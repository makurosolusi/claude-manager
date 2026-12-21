import { getSession, loadSession } from "@/lib/api.write.ts";
import { pickMime, sendAudio, type MicResult } from "@/lib/mic.record.ts";
import { fetchClip } from "@/lib/voice.browser.ts";
import { createVad, type Vad } from "@/lib/conversation.vad.ts";
import { warn } from "@/lib/conversation.start.ts";
import { micTap } from "@/lib/companion.mouth.ts";

// The conversation mic's audio parts (conversation.loop.ts): one open mic with its level reader, recorder and voice detector, started
// fresh for each listening turn, released with or without what it recorded and written down; and a reply clip fetched for playing.

export interface Mic { stream: MediaStream; source: MediaStreamAudioSourceNode; analyser: AnalyserNode; buf: Float32Array<ArrayBuffer>; rec: MediaRecorder; chunks: Blob[]; vad: Vad; recAt: number }
export interface Clip { blob: Blob; ms: number; heard: number }

/** The mic kept open while a reply plays (T-877): the strongest echo cancellation the browser grants ("all" where Chrome knows it, else
 *  on), noise suppression on and gain control off, so our own reply stays quiet next to the owner's voice. */
export async function bargeStream(): Promise<MediaStream> {
  const audio = (echoCancellation: unknown) => ({ echoCancellation, noiseSuppression: true, autoGainControl: false }) as MediaTrackConstraints;
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: audio("all") });
  } catch (err) {
    const name = (err as Error)?.name;
    if (name !== "TypeError" && name !== "OverconstrainedError") throw err; // denied or no mic: the same answer again
    return navigator.mediaDevices.getUserMedia({ audio: audio(true) });
  }
}

/** A level reader on `stream`, for the voice detector. */
export function levelOf(ctx: AudioContext, stream: MediaStream): Pick<Mic, "stream" | "source" | "analyser" | "buf"> {
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(analyser);
  micTap(analyser); // the companion's listening ring reads the same level
  return { stream, source, analyser, buf: new Float32Array(analyser.fftSize) };
}

/** Fetches and decodes reply clip `id` on `ctx`; null when it is gone, unreadable, or `ctx` is no longer `current()`. */
export async function loadClip(id: string, ctx: AudioContext, current: () => AudioContext | null): Promise<AudioBuffer | null> {
  const blob = await fetchClip(id).catch((err: unknown) => { warn(`clip ${id} could not be fetched`)(err); return null; });
  const bytes = blob ? await blob.arrayBuffer() : null;
  if (!bytes || current() !== ctx) return null;
  return ctx.decodeAudioData(bytes).catch((err: unknown) => { warn(`clip ${id} could not be decoded`)(err); return null; });
}

/** Starts a new recording on `m`'s stream (fresh chunks and detector); `sliceMs` cuts it in timeslices, `onChunk` sees each one;
 *  `floor` is the room's noise when this mic has no detector yet. */
export function record(m: Pick<Mic, "stream"> & Partial<Mic>, sliceMs: number | undefined, onChunk: (b: Blob) => void, floor: number | null): Mic {
  const mime = pickMime((t) => MediaRecorder.isTypeSupported(t));
  const rec = new MediaRecorder(m.stream, mime ? { mimeType: mime } : undefined);
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => { if (e.data.size > 0) { chunks.push(e.data); onChunk(e.data); } };
  rec.start(sliceMs);
  const recAt = Date.now();
  return Object.assign(m, { rec, chunks, recAt, vad: createVad(recAt, m.vad?.floor() ?? floor) }) as Mic;
}

/** Writes `clip` down through the listening provider, with this tab's session. */
export async function transcribe(clip: Clip): Promise<MicResult> {
  const token = (getSession() ?? (await loadSession().catch(() => null)))?.token ?? "";
  return sendAudio(clip.blob, clip.ms / 1000, token);
}

/** Releases `m`; with `keep`, resolves to what was recorded. */
export function releaseMic(m: Mic, keep: boolean): Promise<Clip | null> {
  m.source.disconnect();
  const r = m.rec;
  const done = new Promise<Clip | null>((resolve) => {
    if (!keep || r.state === "inactive") return resolve(null);
    r.onstop = () => resolve({ blob: new Blob(m.chunks, { type: r.mimeType }), ms: Date.now() - m.recAt, heard: m.vad.heard() });
  });
  if (r.state !== "inactive") r.stop();
  m.stream.getTracks().forEach((t) => t.stop());
  return done;
}
