// The sounds of the trial: voices made once by this computer's own engine, ringtones of macOS, and the timeline they are laid on.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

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

/** What a microphone opened at `from` (ms) hears for `seconds`: the rest of what sounds already, what comes later, and the room. */
export function render(placed: readonly Placed[], from: number, seconds: number): Float32Array {
  const out = new Float32Array(Math.round(seconds * RATE));
  let seed = 1;
  for (let i = 0; i < out.length; i++) {
    seed = (seed * 48_271) % 2_147_483_647; // the same noise at every run
    out[i] = (seed / 1_073_741_823.5 - 1) * amp(ROOM_DB) * Math.sqrt(3);
  }
  for (const { at, samples } of placed) {
    const shift = Math.round(((at - from) / 1000) * RATE);
    for (let i = Math.max(0, -shift); i < samples.length && i + shift < out.length; i++) out[i + shift]! += samples[i]!;
  }
  return out;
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

/** Said by `voice`, or `seconds` of a sound file. */
export type Sound = { voice: string; text: string } | { file: string; seconds: number };
export const isSpeech = (s: Sound): s is { voice: string; text: string } => "voice" in s;

const pathOf = (dir: string, s: Sound): string => join(dir, `${isSpeech(s) ? s.voice : "tone"}-${Bun.hash(JSON.stringify(s)).toString(36)}.wav`);

async function convert(file: string, to: string): Promise<void> {
  const proc = Bun.spawn(["afconvert", "-f", "WAVE", "-d", `LEI16@${RATE}`, "-c", "1", file, to], { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  const err = await new Response(proc.stderr).text();
  if ((await proc.exited) !== 0) throw new Error(`afconvert ${file}: ${err.trim()}`);
}

/** Makes what is missing in `dir` and returns every sound, ready to be laid on a timeline. Speech files are looked up in the app folder of this process. */
export async function loadSounds(dir: string, sounds: readonly Sound[]): Promise<(s: Sound) => Float32Array> {
  mkdirSync(dir, { recursive: true });
  const missing = sounds.filter((s) => !existsSync(pathOf(dir, s)));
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
    const path = pathOf(dir, s);
    let x = held.get(path);
    if (!x) held.set(path, (x = level(readWav(readFileSync(path)), !isSpeech(s))));
    return isSpeech(s) ? x : x.subarray(0, Math.round(s.seconds * RATE));
  };
}
