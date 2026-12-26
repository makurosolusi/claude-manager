import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A shared video loses its location and device metadata when ffmpeg is already on the machine (a plain remux, no re-encoding).

/** The host may run as a service with a short PATH, so the usual install folders are searched too. */
const EXTRA_PATH = "/opt/homebrew/bin:/usr/local/bin";
const TIMEOUT_MS = 60_000;
/** The demuxer is named, never guessed, so a file cannot pass itself off as a playlist that pulls in other files. */
const DEMUXER: Record<string, string> = { ".mp4": "mov", ".webm": "matroska" };

/** The video without its metadata, or null when it could not be removed (no ffmpeg, or it failed): `why` then says which. */
export async function stripVideo(bytes: Uint8Array, ext: string, log: (line: string) => void): Promise<{ bytes: Uint8Array | null; why?: string }> {
  const demuxer = DEMUXER[ext];
  if (!demuxer) return { bytes: null, why: `a ${ext} file cannot be rewritten` };
  const ffmpeg = Bun.which("ffmpeg", { PATH: `${process.env.PATH ?? ""}:${EXTRA_PATH}` });
  if (!ffmpeg) return { bytes: null, why: "no ffmpeg on this machine" };
  const dir = mkdtempSync(join(tmpdir(), "cm-proof-"));
  try {
    const from = join(dir, `in${ext}`);
    const to = join(dir, `out${ext}`);
    writeFileSync(from, bytes, { mode: 0o600 });
    // Picture and sound only: phones keep GPS in data tracks too.
    const run = Bun.spawn([ffmpeg, "-v", "error", "-nostdin", "-protocol_whitelist", "file", "-f", demuxer, "-i", from,
      "-map", "0:v", "-map", "0:a?", "-map_metadata", "-1", "-map_chapters", "-1", "-c", "copy", "-fflags", "+bitexact", to],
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
