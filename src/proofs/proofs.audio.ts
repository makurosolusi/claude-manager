import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WAVE_LEVELS } from "./proofs.types.ts";
import { findFfmpeg, INPUT } from "./proofs.video.ts";

// A shared sound is rewritten without its metadata (wav, flac and bare aac as m4a, so a player can seek), and measured for
// the card: its length and its loudness over that length. All of it only when ffmpeg is on the machine.

const TIMEOUT_MS = 60_000;
/** The demuxer is named, never guessed (see proofs.video.ts). */
const DEMUXER: Record<string, string> = { ".mp3": "mp3", ".m4a": "mov", ".wav": "wav", ".ogg": "ogg", ".oga": "ogg", ".aac": "aac", ".flac": "flac" };
const FASTSTART = ["-movflags", "+faststart"];
const TO_AAC = { ext: ".m4a", args: ["-c:a", "aac", "-b:a", "192k", ...FASTSTART] };
const COPY_M4A = { ext: ".m4a", args: ["-c", "copy", ...FASTSTART] };
const OUTPUT: Record<string, { ext: string; args: string[] }> = {
  ".wav": TO_AAC, ".flac": TO_AAC, ".aac": COPY_M4A, ".m4a": COPY_M4A,
  ".mp3": { ext: ".mp3", args: ["-c", "copy", "-id3v2_version", "0"] },
  ".ogg": { ext: ".ogg", args: ["-c", "copy"] }, ".oga": { ext: ".oga", args: ["-c", "copy"] },
};
const RATE = 8000;
/** 20 ms of samples: the window whose loudness is measured. */
const WINDOW = RATE / 50;
/** Silent to loud; none is a hex digit (see ProofTrack.wave). */
const LETTERS = "klmnopqrst";

/** `windows` (the RMS of each) as WAVE_LEVELS letters: each part's RMS, linear against the loudest part. */
function waveOf(windows: readonly number[]): string {
  const parts = Array.from({ length: WAVE_LEVELS }, (_, i) => {
    const from = Math.floor((i * windows.length) / WAVE_LEVELS);
    const to = Math.max(from + 1, Math.floor(((i + 1) * windows.length) / WAVE_LEVELS));
    let squares = 0;
    for (let j = from; j < to; j++) squares += windows[j]! ** 2;
    return Math.sqrt(squares / (to - from));
  });
  const top = Math.max(...parts);
  return parts.map((v) => LETTERS[top ? Math.round((v / top) * (LETTERS.length - 1)) : 0]).join("");
}

/** Decodes to mono samples read as they come, keeping one number per window; null when not one sample came out, `{}` when it broke midway. */
async function measure(ffmpeg: string, demuxer: string, from: string): Promise<{ ms?: number; wave?: string } | null> {
  const run = Bun.spawn([ffmpeg, "-v", "error", ...INPUT, demuxer, "-i", from, "-map", "0:a:0", "-ac", "1", "-ar", String(RATE), "-f", "s16le", "pipe:1"],
    { stdout: "pipe", stderr: "ignore", timeout: TIMEOUT_MS });
  const windows: number[] = [];
  let sum = 0, filled = 0, samples = 0;
  let odd: number | null = null; // the first byte of a sample cut in two by a chunk
  const add = (low: number, high: number) => {
    const v = ((high << 8) | low) << 16 >> 16;
    sum += v * v;
    samples++;
    if (++filled < WINDOW) return;
    windows.push(Math.sqrt(sum / filled));
    sum = filled = 0;
  };
  for await (const chunk of run.stdout) {
    let i = 0;
    if (odd !== null && chunk.length) {
      add(odd, chunk[i++]!);
      odd = null;
    }
    for (; i + 1 < chunk.length; i += 2) add(chunk[i]!, chunk[i + 1]!);
    if (i < chunk.length) odd = chunk[i]!;
  }
  const code = await run.exited;
  if (!samples) return null;
  if (code !== 0) return {};
  if (filled) windows.push(Math.sqrt(sum / filled));
  return { ms: Math.round((samples / RATE) * 1000), wave: waveOf(windows) };
}

export interface Sound {
  bytes: Uint8Array;
  /** What `bytes` are; the source's own extension when it was not rewritten. */
  ext: string;
  /** Why the file is as it came, its metadata not removed. */
  why?: string;
  ms?: number;
  wave?: string;
}

/**
 * The sound of `bytes` (`ext` names its format) as it is to be stored; null when ffmpeg is there and decodes not one sample
 * of it. A file that only cannot be rewritten, or every file without ffmpeg, stays as it came.
 */
export async function prepareSound(bytes: Uint8Array, ext: string, log: (line: string) => void): Promise<Sound | null> {
  const ffmpeg = findFfmpeg();
  const demuxer = DEMUXER[ext];
  const out = OUTPUT[ext];
  if (!ffmpeg || !demuxer || !out) return { bytes, ext, why: ffmpeg ? `a ${ext} file cannot be rewritten` : "no ffmpeg on this machine" };
  const dir = mkdtempSync(join(tmpdir(), "cm-proof-"));
  try {
    const from = join(dir, `in${ext}`);
    const to = join(dir, `out${out.ext}`);
    writeFileSync(from, bytes, { mode: 0o600 });
    // The first sound stream only: a cover picture is a video stream.
    const run = Bun.spawn([ffmpeg, "-v", "error", ...INPUT, demuxer, "-i", from, "-map", "0:a:0", "-map_metadata", "-1", "-map_chapters", "-1", ...out.args, "-fflags", "+bitexact", "-flags:a", "+bitexact", to],
      { stdout: "ignore", stderr: "ignore", timeout: TIMEOUT_MS });
    const code = await run.exited;
    const measured = await measure(ffmpeg, demuxer, from);
    if (!measured?.wave) log(`proof: ffmpeg could not ${measured ? "measure" : "decode"} a ${ext} sound`);
    if (!measured) return null;
    if (code === 0) return { bytes: new Uint8Array(readFileSync(to)), ext: out.ext, ...measured };
    log(`proof: ffmpeg could not rewrite a ${ext} sound (exit ${code})`);
    return { bytes, ext, why: "ffmpeg could not rewrite this file", ...measured };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
