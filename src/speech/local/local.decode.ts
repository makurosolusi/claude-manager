// Any recording a browser or Telegram makes, as plain sound: 16 kHz, mono. The kind is judged by the bytes.
import { existsSync } from "node:fs";
import { lstat, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BufferSource, EncodedPacketSink, Input, OGG, WEBM } from "mediabunny";
import { OpusDecoder, OpusDecoderWebWorker } from "opus-decoder";

// The package wrongly says it has no side effects: without this reference a minified build dies with "is not defined".
export const keptForTheBundler = OpusDecoderWebWorker;

const RATE = 16_000;
const OPUS_RATE = 48_000;
const AFCONVERT_BIN = "/usr/bin/afconvert";
const CONVERT_TIMEOUT_MS = 30_000;
const WAV_PCM = 1;
const WAV_FLOAT = 3;
const WAV_EXTENSIBLE = 0xfffe;

export class UnreadableSound extends Error {
  override name = "UnreadableSound";
}

/** Tests choose the converter; null = none. */
export interface DecodeTools {
  afconvert?: string | null;
  ffmpeg?: string | null;
}

const ascii = (bytes: Uint8Array, at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length));

/** Linear between samples going up; the average of the covered span going down. */
function resample(input: Float32Array, rate: number): Float32Array {
  if (rate === RATE) return input;
  const step = rate / RATE;
  const out = new Float32Array(Math.floor(input.length / step));
  for (let i = 0; i < out.length; i++) {
    const from = i * step;
    if (step < 1) {
      const at = Math.floor(from);
      const a = input[at]!;
      out[i] = a + ((input[at + 1] ?? a) - a) * (from - at);
      continue;
    }
    const to = Math.min(from + step, input.length);
    let sum = 0;
    for (let at = Math.floor(from); at < to; at++) sum += input[at]! * (Math.min(at + 1, to) - Math.max(at, from));
    out[i] = sum / (to - from);
  }
  return out;
}

/** The WAV kinds read here; null for another encoding, which a converter may know. */
function decodeWav(bytes: Uint8Array): Float32Array | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let fmt: { format: number; channels: number; rate: number; bits: number } | undefined;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const id = ascii(bytes, at, 4);
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (id === "fmt " && size >= 16 && body + 16 <= bytes.length) {
      let format = view.getUint16(body, true);
      if (format === WAV_EXTENSIBLE && size >= 40 && body + 26 <= bytes.length) format = view.getUint16(body + 24, true);
      fmt = { format, channels: view.getUint16(body + 2, true), rate: view.getUint32(body + 4, true), bits: view.getUint16(body + 14, true) };
    } else if (id === "data" && fmt) {
      const { format, channels, rate, bits } = fmt;
      if (!(format === WAV_PCM && [8, 16, 24, 32].includes(bits)) && !(format === WAV_FLOAT && bits === 32)) return null;
      if (channels < 1 || channels > 32 || rate < 1_000 || rate > 768_000) return null;
      const width = bits / 8;
      // A recorder that never wrote the size, or a cut file: read what is there.
      const frames = Math.floor(Math.min(size, bytes.length - body) / (width * channels));
      const mono = new Float32Array(frames);
      const sample = (p: number): number => {
        if (format === WAV_FLOAT) return view.getFloat32(p, true) || 0;
        if (bits === 8) return (view.getUint8(p) - 128) / 128;
        if (bits === 16) return view.getInt16(p, true) / 32768;
        if (bits === 24) return (view.getUint16(p, true) | (view.getInt8(p + 2) << 16)) / 8388608;
        return view.getInt32(p, true) / 2147483648;
      };
      for (let i = 0; i < frames; i++) {
        let sum = 0;
        for (let c = 0; c < channels; c++) sum += sample(body + (i * channels + c) * width);
        mono[i] = sum / channels;
      }
      return resample(mono, rate);
    }
    at = body + size + (size % 2);
  }
  return null;
}

/** WebM or Ogg with Opus inside; null when it holds another codec. A cut file gives the part that could be read. */
async function decodeOpus(bytes: Uint8Array): Promise<Float32Array | null> {
  const input = new Input({ source: new BufferSource(bytes), formats: [WEBM, OGG] });
  const frames: Uint8Array[] = [];
  let channels = 1;
  let preSkip = 0;
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw new UnreadableSound("the recording holds no sound");
    if ((await track.getCodec()) !== "opus") return null;
    channels = await track.getNumberOfChannels();
    if (channels > 2) return null;
    const description = (await track.getDecoderConfig())?.description;
    const head = description && new Uint8Array(ArrayBuffer.isView(description) ? description.buffer.slice(description.byteOffset) : description);
    // OpusHead counts the pre-skip at 48 kHz; the decoder counts at its own rate.
    preSkip = Math.round(((head && head.length >= 12 ? head[10]! | (head[11]! << 8) : 312) * RATE) / OPUS_RATE);
    for await (const packet of new EncodedPacketSink(track).packets()) frames.push(packet.data);
  } catch (err) {
    if (!frames.length) throw new UnreadableSound(`the recording can't be read: ${(err as Error).message}`, { cause: err });
  } finally {
    input.dispose();
  }
  if (!frames.length) throw new UnreadableSound("the recording holds no sound");
  const decoder = new OpusDecoder({ sampleRate: RATE, channels, preSkip });
  try {
    await decoder.ready;
    const [left, right] = decoder.decodeFrames(frames).channelData;
    if (!left?.length) throw new UnreadableSound("the recording can't be decoded");
    return right ? left.map((v, i) => (v + right[i]!) / 2) : left.slice();
  } finally {
    decoder.free();
  }
}

const SOUND_PREFIX = "cm-sound-";
const LEFTOVER_MS = 60 * 60_000;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** Removes recordings an engine that was killed left in the temp folder: older than an hour, or whose process is gone. A link is removed, never followed. */
export async function sweepSound(root = tmpdir(), log: (line: string) => void = console.warn): Promise<void> {
  try {
    for (const name of await readdir(root)) {
      if (!name.startsWith(SOUND_PREFIX)) continue;
      const path = join(root, name);
      try {
        const pid = Number(/^(\d+)-/.exec(name.slice(SOUND_PREFIX.length))?.[1] ?? 0);
        if (Date.now() - (await lstat(path)).mtimeMs > LEFTOVER_MS || (pid && !alive(pid))) await rm(path, { recursive: true, force: true });
      } catch (err) {
        log(`speech: a left-over recording was not removed: ${(err as Error).message}`);
      }
    }
  } catch (err) {
    log(`speech: left-over recordings in the temp folder were not looked for: ${(err as Error).message}`);
  }
}

/** m4a, mp3 and the rest, through the converter this machine has. */
async function convert(bytes: Uint8Array, tools: DecodeTools): Promise<Float32Array> {
  const afconvert = tools.afconvert !== undefined ? tools.afconvert : process.platform === "darwin" ? AFCONVERT_BIN : null;
  const ffmpeg = tools.ffmpeg !== undefined ? tools.ffmpeg : Bun.which("ffmpeg");
  const mac = afconvert && existsSync(afconvert) ? afconvert : null;
  if (!mac && !ffmpeg) throw new UnreadableSound("this computer can't read this kind of recording");
  const dir = await mkdtemp(join(tmpdir(), `${SOUND_PREFIX}${process.pid}-`));
  try {
    const kind = ascii(bytes, 4, 4) === "ftyp" ? "m4a" : ascii(bytes, 0, 3) === "ID3" || bytes[0] === 0xff ? "mp3" : "bin";
    const from = join(dir, `clip.${kind}`);
    const to = join(dir, "clip16k.wav");
    await Bun.write(from, bytes, { mode: 0o600 });
    const argv = mac
      ? [mac, "-f", "WAVE", "-d", `LEI16@${RATE}`, "-c", "1", from, to]
      : [ffmpeg!, "-nostdin", "-protocol_whitelist", "file", "-i", from, "-ar", String(RATE), "-ac", "1", "-f", "wav", to];
    const child = Bun.spawn(argv, { stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: CONVERT_TIMEOUT_MS, killSignal: "SIGKILL" });
    const code = await child.exited;
    const wav = code === 0 && existsSync(to) ? decodeWav(new Uint8Array(await Bun.file(to).arrayBuffer())) : null;
    if (!wav?.length) throw new UnreadableSound(`the recording can't be read (converter code ${code})`);
    return wav;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The mime a sender claims is not trusted. */
export async function decodeSound(bytes: Uint8Array, _mime?: string, tools: DecodeTools = {}): Promise<Float32Array> {
  if (!bytes.length) throw new UnreadableSound("the recording is empty");
  let sound: Float32Array | null = null;
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WAVE") sound = decodeWav(bytes);
  else if (ascii(bytes, 0, 4) === "OggS" || ascii(bytes, 0, 4) === "\x1a\x45\xdf\xa3") sound = await decodeOpus(bytes);
  sound ??= await convert(bytes, tools);
  if (!sound.length) throw new UnreadableSound("the recording holds no sound");
  return sound;
}
