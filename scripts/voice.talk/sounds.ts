// The sounds of the trial: voices made once by this computer's own engine, ringtones of macOS, and the timeline they are laid on.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { VOICE_TAKE } from "../../src/speech/local/local.tts.ts";

export const RATE = 48_000;
/** The level of what is said, and of the room, in dB below full scale. */
const SOUND_DB = -20, ROOM_DB = -58;
/** Quieter than this against the loudest part is a pause and does not count for the level. */
const ACTIVE = 0.05;
const FRAME = RATE / 50;

const amp = (db: number): number => 10 ** (db / 20);

/** The samples of a mono or stereo 16-bit or float WAV, as mono at RATE. */
export function readWav(bytes: Uint8Array): Float32Array {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("not a WAV file");
  let format = 1, channels = 1, rate = RATE, bits = 16;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const size = v.getUint32(at + 4, true), body = at + 8;
    if (tag(at) === "fmt ") {
      format = v.getUint16(body, true);
      channels = v.getUint16(body + 2, true);
      rate = v.getUint32(body + 4, true);
      bits = v.getUint16(body + 14, true);
    } else if (tag(at) === "data") {
      const width = bits / 8, n = Math.floor(Math.min(size, bytes.length - body) / width / channels);
      const one = (i: number) => (format === 3 ? v.getFloat32(i, true) : v.getInt16(i, true) / 32_768);
      const mono = Float32Array.from({ length: n }, (_, i) => {
        let sum = 0;
        for (let c = 0; c < channels; c++) sum += one(body + (i * channels + c) * width);
        return sum / channels;
      });
      return resample(mono, rate);
    }
    at = body + size + (size % 2);
  }
  throw new Error("the WAV file holds no sound");
}

/** `x` at `from` Hz as RATE, between two samples in a straight line. */
export function resample(x: Float32Array, from: number): Float32Array {
  if (from === RATE) return x;
  const n = Math.floor((x.length * RATE) / from);
  return Float32Array.from({ length: n }, (_, i) => {
    const p = (i * from) / RATE, a = Math.floor(p);
    return x[a]! + ((x[a + 1] ?? x[a]!) - x[a]!) * (p - a);
  });
}

/** `x` as loud as SOUND_DB where it sounds, without the silence before and after it; `whole` keeps the end of a tone that fades out. */
export function level(x: Float32Array, whole = false): Float32Array {
  const frames: number[] = [];
  for (let i = 0; i < x.length; i += FRAME) {
    const f = x.subarray(i, i + FRAME);
    frames.push(Math.sqrt(f.reduce((s, y) => s + y * y, 0) / f.length));
  }
  const top = Math.max(0, ...frames);
  if (!top) throw new Error("the sound is silent");
  const loud = frames.filter((r) => r > top * ACTIVE);
  const rms = Math.sqrt(loud.reduce((s, r) => s + r * r, 0) / loud.length);
  const first = frames.findIndex((r) => r > top * ACTIVE), last = frames.findLastIndex((r) => r > top * ACTIVE);
  const gain = amp(SOUND_DB) / rms;
  return x.slice(first * FRAME, whole ? undefined : (last + 1) * FRAME).map((y) => Math.max(-1, Math.min(1, y * gain)));
}

export interface Placed { at: number; samples: Float32Array }

const ROOM_TOP = amp(ROOM_DB) * Math.sqrt(3);

/** The quiet noise of the room: a microphone never hears nothing. */
export function room(seconds: number): Float32Array {
  let seed = 1;
  return new Float32Array(Math.round(seconds * RATE)).map(() => {
    seed = (seed * 48_271) % 2_147_483_647; // the same noise at every run
    return (seed / 1_073_741_823.5 - 1) * ROOM_TOP;
  });
}

/** How loud all of `placed` may sound: two sounds at once may be louder than a recording can hold, then all are softer, so nothing is cut off. */
export function gainOf(placed: readonly Placed[]): number {
  const endOf = (p: Placed) => p.at + (p.samples.length / RATE) * 1000;
  if (!placed.some((a, i) => placed.slice(i + 1).some((b) => a.at < endOf(b) && b.at < endOf(a)))) return 1;
  const from = Math.min(...placed.map((p) => p.at));
  const sum = new Float32Array(Math.ceil(((Math.max(...placed.map(endOf)) - from) / 1000) * RATE) + 1);
  for (const { at, samples } of placed) {
    const shift = Math.round(((at - from) / 1000) * RATE);
    samples.forEach((y, i) => { sum[i + shift]! += y; });
  }
  return 1 / Math.max(1, sum.reduce((m, y) => Math.max(m, Math.abs(y)), 0) + ROOM_TOP);
}

export function wavOf(x: Float32Array): Uint8Array {
  const v = new DataView(new ArrayBuffer(44 + x.length * 2));
  const put = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  put(0, "RIFF"); v.setUint32(4, 36 + x.length * 2, true); put(8, "WAVEfmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  put(36, "data"); v.setUint32(40, x.length * 2, true);
  x.forEach((y, i) => v.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, y)) * 32_767), true));
  return new Uint8Array(v.buffer);
}

interface Speech { voice: string; text: string }
/** Said by `voice`, or `seconds` of a sound file; `recorded`: people talk in it. `db`: so much louder than the others, softer below 0. */
export type Sound = (Speech | { file: string; seconds: number; recorded?: true }) & { db?: number };
export const isSpeech = (s: Sound): s is Speech & { db?: number } => "voice" in s;

/** A recording longer than this is cut. */
const RECORDED_S = 8;
const RECORDED = /^[^.].*\.(?:wav|m4a|mp3|flac)$/i;

/** The recordings in `folder`, by name. */
export function recordings(folder: string): Sound[] {
  let names: string[];
  try {
    names = readdirSync(folder).filter((n) => RECORDED.test(n)).sort();
  } catch (err) {
    throw new Error(`the folder "${folder}" can't be read (${(err as NodeJS.ErrnoException).code})`);
  }
  if (!names.length) throw new Error(`the folder "${folder}" holds no wav, m4a, mp3 or flac file`);
  return names.map((n) => ({ file: resolve(folder, n), seconds: RECORDED_S, recorded: true }));
}

/** What is laid on the timeline of `x`, the samples of the file of `s`. */
export function shape(s: Sound, x: Float32Array): Float32Array {
  const cut = (y: Float32Array, seconds: number) => y.subarray(0, Math.round(seconds * RATE));
  const y = isSpeech(s) ? level(x) : s.recorded ? level(cut(x, s.seconds)) : cut(level(x, true), s.seconds);
  const gain = amp(s.db ?? 0);
  return s.db ? y.map((v) => v * gain) : y;
}

// Speech is made again when the voice sounds different (VOICE_TAKE).
const pathOf = (dir: string, { db: _, ...s }: Sound): string => join(dir, `${isSpeech(s) ? s.voice : "tone"}-${Bun.hash(JSON.stringify(isSpeech(s) ? { ...s, take: VOICE_TAKE } : s)).toString(36)}.wav`);

async function convert(file: string, to: string): Promise<void> {
  const proc = Bun.spawn(["afconvert", "-f", "WAVE", "-d", `LEI16@${RATE}`, "-c", "1", file, to], { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  const err = await new Response(proc.stderr).text();
  if ((await proc.exited) !== 0) throw new Error(`afconvert ${file}: ${err.trim()}`);
}

/** Makes what is missing in `dir` and returns every sound, ready to be laid on a timeline. Speech files are looked up in the app folder of this process. */
export async function loadSounds(dir: string, sounds: readonly Sound[]): Promise<(s: Sound) => Float32Array> {
  mkdirSync(dir, { recursive: true });
  // A recording may have changed under the same name, so it is always read again.
  const missing = [...new Map(sounds.map((s) => [pathOf(dir, s), s])).entries()].flatMap(([path, s]) => (!existsSync(path) || (!isSpeech(s) && s.recorded) ? [s] : []));
  for (const s of missing) if (!isSpeech(s)) await convert(s.file, pathOf(dir, s));
  const words = missing.filter(isSpeech);
  if (words.length) {
    const { ensureFiles } = await import("../../src/speech/local/local.files.ts");
    const { createSpeaker, loadVoice } = await import("../../src/speech/local/local.tts.ts");
    const speaker = createSpeaker({ files: () => ensureFiles("speak"), load: loadVoice });
    try {
      for (const s of words) {
        const res = await speaker.speak(new Request("http://127.0.0.1/v1/audio/speech", { method: "POST", body: JSON.stringify({ input: s.text, voice: s.voice, lang: "id" }) }));
        writeFileSync(pathOf(dir, s), new Uint8Array(await res.arrayBuffer()));
      }
    } finally {
      speaker.close();
    }
  }
  const held = new Map<string, Float32Array>();
  return (s) => {
    const key = JSON.stringify(s);
    let x = held.get(key);
    if (!x) held.set(key, (x = shape(s, readWav(readFileSync(pathOf(dir, s))))));
    return x;
  };
}
