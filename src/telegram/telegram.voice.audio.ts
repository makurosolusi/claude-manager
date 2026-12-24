import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { audioType } from "../voice/voice.tts.ts";

// Spoken audio as a file Telegram's sendVoice takes (OGG/Opus, MP3, M4A). MP3 goes as it is; WAV (the Mac's own voice,
// some provider models) is converted in a private temporary folder.

const AFCONVERT_BIN = "/usr/bin/afconvert";
const CONVERT_TIMEOUT_MS = 30_000;

export interface VoiceFileOptions {
  afconvert?: string;
  /** The ffmpeg used without afconvert; null = none. */
  ffmpeg?: string | null;
  timeoutMs?: number;
  /** Where the private folder is made. */
  tmp?: string;
  /** Runs one converter and gives its exit code; throws when it does not finish in time. */
  run?: (argv: string[], timeoutMs: number) => Promise<number>;
}

async function runTool(argv: string[], timeoutMs: number): Promise<number> {
  const signal = AbortSignal.timeout(timeoutMs);
  const p = Bun.spawn(argv, { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  const stop = () => p.kill("SIGKILL");
  signal.addEventListener("abort", stop, { once: true });
  try {
    const code = await p.exited;
    if (signal.aborted) throw new Error(`did not finish within ${timeoutMs} ms`);
    return code;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

export async function toVoiceFile(audio: Uint8Array, o: VoiceFileOptions = {}): Promise<{ file: Blob; filename: string } | { why: string }> {
  if (!audio.length) return { why: "the voice made no audio" };
  if (audioType(audio) === "audio/mpeg") return { file: new Blob([new Uint8Array(audio)], { type: "audio/mpeg" }), filename: "voice.mp3" };
  const afconvert = o.afconvert ?? AFCONVERT_BIN;
  const ffmpeg = o.ffmpeg !== undefined ? o.ffmpeg : Bun.which("ffmpeg");
  const tool = existsSync(afconvert)
    ? { name: "afconvert", filename: "voice.m4a", type: "audio/mp4", argv: (from: string, to: string) => [afconvert, "-f", "m4af", "-d", "aac", from, to] }
    : ffmpeg
      ? { name: "ffmpeg", filename: "voice.ogg", type: "audio/ogg", argv: (from: string, to: string) => [ffmpeg, "-nostdin", "-i", from, "-c:a", "libopus", to] }
      : null;
  if (!tool) return { why: "this machine can't turn WAV audio into a voice note: it has neither afconvert nor ffmpeg" };
  let dir: string | null = null;
  try {
    dir = await mkdtemp(join(o.tmp ?? tmpdir(), "cm-note-"));
    const from = join(dir, "clip.wav");
    const to = join(dir, tool.filename);
    await Bun.write(from, audio, { mode: 0o600 });
    const code = await (o.run ?? runTool)(tool.argv(from, to), o.timeoutMs ?? CONVERT_TIMEOUT_MS);
    if (code !== 0) return { why: `${tool.name} could not convert the audio (code ${code})` };
    const bytes = await Bun.file(to).arrayBuffer();
    if (!bytes.byteLength) return { why: `${tool.name} made an empty file` };
    return { file: new Blob([bytes], { type: tool.type }), filename: tool.filename };
  } catch (err) {
    return { why: `${tool.name} could not convert the audio: ${err instanceof Error ? err.message : String(err)}`.slice(0, 200) };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}
