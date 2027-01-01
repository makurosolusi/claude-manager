import { getSession, loadSession } from "@/lib/api.write.ts";
import { MIC_SAY, pickMime, sendAudio, trimClip, type MicResult } from "@/lib/mic.record.ts";
import { fetchClip } from "@/lib/voice.browser.ts";
import { CONV, CONV_SAY, createVad, rmsOf, speechWindows, type Hear, type Span, type Vad } from "@/lib/conversation.vad.ts";
import { keepClock, speechProbe, type Probe } from "@/lib/vad.probe.ts";
import { warn } from "@/lib/conversation.start.ts";
import { micTap } from "@/lib/companion.mouth.ts";

// The conversation mic's audio parts (conversation.loop.ts): what reads the kept microphone (conversation.kept.ts) in one turn, its level
// reader, neural speech detector (vad.probe.ts), recorder and turn detector, started fresh for each turn and released with or without what
// they recorded, which is then written down; and a reply clip fetched for playing.

/** `stream` and `source` are the sound this turn reads and records; `real` is the microphone's own stream and `head` its node. They are the
 *  same unless the turn is made louder (liftedOf); then `room` measures the noise of the raw sound. */
export interface Mic { stream: MediaStream; real: MediaStream; source: AudioNode; head: AudioNode; room?: Room; analyser: AnalyserNode; buf: Float32Array<ArrayBuffer>; probe: Probe; rec: MediaRecorder; chunks: Blob[]; vad: Vad; recAt: number }
/** `clear`: its clear voice (Vad.clear); `speech`: the parts with the owner's voice and a little pad (speechWindows), empty when nothing
 *  was said. */
export interface Clip { blob: Blob; ms: number; heard: number; clear: number | null; speech: Span[] }

/** One reading of `m`: its level (the companion's ring and the echo gate use it too) and the speech probability since the last one. */
export function hear(m: Pick<Mic, "analyser" | "buf" | "probe" | "room">): Hear {
  m.analyser.getFloatTimeDomainData(m.buf);
  const h = { rms: rmsOf(m.buf), prob: m.probe.read() };
  m.room?.hear(h.prob);
  return h;
}

/** The conversation's microphone, open from its first turn to its end, also while a reply plays (T-877, T-2593): echo cancellation on (it cancels peer-connection audio, which is how the reply plays,
 *  conversation.out.ts), noise suppression on and gain control off, so our own reply stays quiet next to the owner's voice. Never "all":
 *  on macOS Chrome builds it from a system-audio tap that can end the track or deliver silence. */
export function bargeStream(): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false } });
}

/** What the browser actually granted on `stream`'s mic, for the talk-over logs. */
export interface MicReport { ec: string; agc: boolean | null; ns: boolean | null; rate: number | null; state: string; muted: boolean; label: string }

/** Reads `stream`'s first audio track: its granted processing, sample rate and whether it is live; "none" when there is no track. */
export function micReport(stream: MediaStream): MicReport {
  const track = stream.getAudioTracks()[0];
  if (!track) return { ec: "none", agc: null, ns: null, rate: null, state: "none", muted: false, label: "" };
  const s = (typeof track.getSettings === "function" ? track.getSettings() : {}) as MediaTrackSettings & { echoCancellation?: unknown };
  return {
    ec: s.echoCancellation === undefined ? "unknown" : String(s.echoCancellation),
    agc: s.autoGainControl ?? null,
    ns: s.noiseSuppression ?? null,
    rate: s.sampleRate ?? null,
    state: track.readyState,
    muted: track.muted,
    label: track.label,
  };
}

/** A mic that is read but not recorded yet. */
export type MicRead = Omit<Mic, "rec" | "chunks" | "vad" | "recAt">;

/** A level reader and the neural speech detector on `stream` (read at `source`), for the voice detectors. */
export function levelOf(ctx: AudioContext, stream: MediaStream, source: AudioNode = ctx.createMediaStreamSource(stream)): MicRead {
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(analyser);
  micTap(analyser); // the companion's listening ring reads the same level
  return { stream, real: stream, source, head: source, analyser, buf: new Float32Array(analyser.fftSize), probe: speechProbe(ctx, source) };
}

/** How his turn is made louder: the numbers of one DynamicsCompressorNode. The browser's gain control is off, for it would also lift our
 *  own reply, so a quiet voice would be missed. The node's own make-up gain lifts quiet sound and holds a loud voice. */
export const TURN_SOUND = { threshold: -30, knee: 10, ratio: 12, attack: 0.003, release: 0.25 } as const;

/** Microphone `real` made louder: the last node of the chain, and the stream it goes into. */
function turnSound(ctx: AudioContext, real: MediaStream): Pick<Mic, "stream" | "source" | "head"> {
  const head = ctx.createMediaStreamSource(real), source = ctx.createDynamicsCompressor(), out = ctx.createMediaStreamDestination();
  for (const key of Object.keys(TURN_SOUND) as (keyof typeof TURN_SOUND)[]) source[key].value = TURN_SOUND[key];
  out.channelCount = 1; // recorded in one channel, like the microphone itself
  head.connect(source);
  source.connect(out);
  keepClock(ctx); // what is recorded comes out of `ctx`
  return { stream: out.stream, source, head };
}

/** The noise of the room on the raw sound, measured during a turn that hears the louder one: over a reply the raw sound is heard, and a
 *  noise measured on the other would be too high for it. */
export interface Room { hear(prob: number | null): void; floor(): number | null }
function roomOf(ctx: AudioContext, head: AudioNode, floor: number | null): Room {
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  head.connect(analyser);
  const buf = new Float32Array(analyser.fftSize), vad = createVad(Date.now(), floor);
  return { hear(prob) { analyser.getFloatTimeDomainData(buf); vad.feed({ rms: rmsOf(buf), prob }, Date.now()); }, floor: vad.floor };
}

/** What reads `real` in his turn, all of it from the sound made louder, or from the raw one where the browser can't do that; `floor`: the
 *  room's noise on the raw sound so far. */
export function liftedOf(ctx: AudioContext, real: MediaStream, floor: number | null): MicRead {
  let t: ReturnType<typeof turnSound>;
  try {
    t = turnSound(ctx, real);
  } catch (err) {
    warn("his turn could not be made louder, so the raw sound is used")(err);
    return levelOf(ctx, real);
  }
  return { ...levelOf(ctx, t.stream, t.source), real, head: t.head, room: roomOf(ctx, t.head, floor) };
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
export function record(m: MicRead & Partial<Mic>, sliceMs: number | undefined, onChunk: (b: Blob) => void, floor: number | null): Mic {
  const mime = pickMime((t) => MediaRecorder.isTypeSupported(t));
  const rec = new MediaRecorder(m.stream, mime ? { mimeType: mime } : undefined);
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => { if (e.data.size > 0) { chunks.push(e.data); onChunk(e.data); } };
  rec.start(sliceMs);
  const recAt = Date.now();
  const least = m.room ? CONV.LIFTED_MIN_LEVEL : CONV.MIN_LEVEL; // `room`: this turn hears the louder sound
  return Object.assign(m, { rec, chunks, recAt, vad: createVad(recAt, m.vad?.floor() ?? floor, null, null, least) }) as Mic;
}

/** What the open recording of `m` holds so far, with `speech` in it (absolute times); it records on, and nothing is taken out of it. */
export function openClip({ rec, chunks, recAt }: Mic, speech: readonly Span[], heard: number, clear: number | null): Promise<Clip> {
  return new Promise((resolve) => {
    rec.addEventListener("dataavailable", () => {
      const ms = Date.now() - recAt;
      resolve({ blob: new Blob(chunks, { type: rec.mimeType }), ms, heard, clear, speech: speechWindows(speech, recAt, ms) });
    }, { once: true });
    rec.requestData();
  });
}

const cuts = new WeakMap<Clip, ReturnType<typeof trimClip>>();
/** `clip` cut to its speech: once, though it is written down and its voice compared. */
export function cutOf(clip: Clip): ReturnType<typeof trimClip> {
  const cut = cuts.get(clip) ?? trimClip(clip.blob, clip.speech, clip.ms);
  cuts.set(clip, cut);
  return cut;
}

/** Writing a clip down may take this long, or this many times its length when that is more. */
export const WRITE_MIN_MS = 15_000;
const WRITE_TIMES = 1.5;

/** Writes `clip` down through the listening provider, with this tab's session: only its speech, so edge silence can't turn into
 *  invented words (T-882); a clip with no speech segment is never sent (T-886). `limited`: a reply waits for it, so it ends in time. */
export async function transcribe(clip: Clip, limited = false): Promise<MicResult> {
  if (!clip.speech.length) return { error: MIC_SAY.quiet, notice: null, code: "silence" };
  const stop = new AbortController();
  const write = async (): Promise<MicResult> => {
    const token = (getSession() ?? (await loadSession().catch(() => null)))?.token ?? "";
    const a = await cutOf(clip);
    return sendAudio(a.blob, a.seconds, token, ((url, init) => fetch(url, { ...init, signal: stop.signal })) as typeof fetch);
  };
  if (!limited) return write();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<MicResult>((resolve) => {
    timer = setTimeout(() => { resolve({ error: CONV_SAY.slow, notice: null }); stop.abort(); }, Math.max(WRITE_MIN_MS, clip.ms * WRITE_TIMES));
  });
  return Promise.race([write(), late]).finally(() => clearTimeout(timer));
}

/** Ends what reads and records in `m`, not the microphone itself (conversation.kept.ts); with `keep`, resolves to what was recorded, with `speech` in it (absolute times). */
export function releaseMic(m: Mic, keep: boolean, speech: readonly Span[] = m.vad.segments()): Promise<Clip | null> {
  m.probe.close();
  m.head.disconnect();
  m.source.disconnect();
  const r = m.rec;
  // The louder sound is this turn's own stream: it ends with it, but only once the recorder gave its last piece.
  const endOwn = () => { if (m.stream !== m.real) m.stream.getTracks().forEach((t) => t.stop()); };
  if (r.state === "inactive") endOwn();
  else r.onstop = endOwn;
  const done = new Promise<Clip | null>((resolve) => {
    if (!keep || r.state === "inactive") return resolve(null);
    r.onstop = () => {
      endOwn();
      const ms = Date.now() - m.recAt;
      resolve({ blob: new Blob(m.chunks, { type: r.mimeType }), ms, heard: m.vad.heard(), clear: m.vad.clear(), speech: speechWindows(speech, m.recAt, ms) });
    };
  });
  if (r.state !== "inactive") r.stop();
  return done;
}
