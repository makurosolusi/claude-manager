import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A shared video loses its location and device metadata when ffmpeg is already on the machine (a plain remux, no re-encoding);
// an mp4 gets its index first, so it plays before it is loaded.

/** The host may run as a service with a short PATH, so the usual install folders are searched too. */
const EXTRA_PATH = "/opt/homebrew/bin:/usr/local/bin";
const TIMEOUT_MS = 60_000;
/** The demuxer is named, never guessed, so a file cannot pass itself off as a playlist that pulls in other files. */
const DEMUXER: Record<string, string> = { ".mp4": "mov", ".webm": "matroska" };

export const findFfmpeg = () => Bun.which("ffmpeg", { PATH: `${process.env.PATH ?? ""}:${EXTRA_PATH}` });
export const INPUT = ["-nostdin", "-protocol_whitelist", "file", "-f"];
const STILL_TIMEOUT_MS = 20_000;

/** A still from near the start of the video (10 % in, at most 1 s) as PNG, and its length. Both are extras: null or absent without ffmpeg or when it fails. */
export async function stillOf(bytes: Uint8Array, ext: string, log: (line: string) => void): Promise<{ png: Uint8Array<ArrayBuffer> | null; ms?: number }> {
  const demuxer = ext === ".gif" ? "gif" : DEMUXER[ext];
  const ffmpeg = findFfmpeg();
  if (!demuxer || !ffmpeg) return { png: null };
  const dir = mkdtempSync(join(tmpdir(), "cm-proof-"));
  try {
    const from = join(dir, `in${ext}`);
    const to = join(dir, "still.png");
    writeFileSync(from, bytes, { mode: 0o600 });
    // With no output ffmpeg only describes the input, and exits 1.
    const probe = Bun.spawn([ffmpeg, "-hide_banner", ...INPUT, demuxer, "-i", from], { stdout: "ignore", stderr: "pipe", timeout: STILL_TIMEOUT_MS });
    const found = /^\s*Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/m.exec(await new Response(probe.stderr).text());
    const ms = found ? Math.round((Number(found[1]) * 3600 + Number(found[2]) * 60 + Number(found[3])) * 1000) : undefined;
    const run = Bun.spawn([ffmpeg, "-v", "error", "-ss", String(Math.min(1000, (ms ?? 0) / 10) / 1000), ...INPUT, demuxer, "-i", from, "-frames:v", "1", to],
      { stdout: "ignore", stderr: "ignore", timeout: STILL_TIMEOUT_MS });
    const code = await run.exited;
    if (code !== 0 || !existsSync(to)) {
      log(`proof: ffmpeg could not take a still of a ${ext} video (exit ${code})`);
      return { png: null, ms };
    }
    return { png: new Uint8Array(readFileSync(to)), ms };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The video without its metadata, or null when it could not be removed (no ffmpeg, or it failed): `why` then says which. */
export async function stripVideo(bytes: Uint8Array, ext: string, log: (line: string) => void): Promise<{ bytes: Uint8Array | null; why?: string }> {
  const demuxer = DEMUXER[ext];
  if (!demuxer) return { bytes: null, why: `a ${ext} file cannot be rewritten` };
  const ffmpeg = findFfmpeg();
  if (!ffmpeg) return { bytes: null, why: "no ffmpeg on this machine" };
  const dir = mkdtempSync(join(tmpdir(), "cm-proof-"));
  try {
    const from = join(dir, `in${ext}`);
    const to = join(dir, `out${ext}`);
    writeFileSync(from, bytes, { mode: 0o600 });
    // Picture and sound only: phones keep GPS in data tracks too.
    const run = Bun.spawn([ffmpeg, "-v", "error", "-nostdin", "-protocol_whitelist", "file", "-f", demuxer, "-i", from,
      "-map", "0:v", "-map", "0:a?", "-map_metadata", "-1", "-map_chapters", "-1", "-c", "copy", "-fflags", "+bitexact", ...(ext === ".mp4" ? ["-movflags", "+faststart"] : []), to],
    { stdout: "ignore", stderr: "ignore", timeout: TIMEOUT_MS });
    const code = await run.exited;
    if (code !== 0) {
      log(`proof: ffmpeg could not rewrite a ${ext} video (exit ${code})`);
      return { bytes: null, why: "ffmpeg could not rewrite this file" };
    }
    return { bytes: new Uint8Array(readFileSync(to)) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
