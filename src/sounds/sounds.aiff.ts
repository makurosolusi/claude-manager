// Uncompressed AIFF and AIFF-C to WAV: Chrome decodes no AIFF, and every macOS system sound is one (24-bit big-endian PCM).
// Pure and bounded: anything it does not understand is null, it never throws.

const WAV_HEADER = 44;
const MAX_CHANNELS = 8;
const MAX_RATE = 384_000;
/** Compression types of AIFF-C that are plain PCM: big-endian ("NONE", "twos") and little-endian ("sowt"). */
const BIG_ENDIAN = ["NONE", "twos"];
const LITTLE_ENDIAN = "sowt";
/** The sample rate is an 80-bit extended float: 15 bits of exponent (biased by this) and 64 of mantissa. */
const EXTENDED_BIAS = 16_383;

interface Common { channels: number; frames: number; bits: number; rate: number; little: boolean }

const tag = (b: Uint8Array, at: number) => String.fromCharCode(b[at]!, b[at + 1]!, b[at + 2]!, b[at + 3]!);

function common(b: Uint8Array, view: DataView, at: number, size: number, compressed: boolean): Common | null {
  if (size < (compressed ? 22 : 18)) return null;
  const channels = view.getUint16(at), frames = view.getUint32(at + 2), bits = view.getUint16(at + 6);
  const mantissa = view.getUint32(at + 10) * 2 ** 32 + view.getUint32(at + 14);
  const rate = Math.round(mantissa * 2 ** ((view.getUint16(at + 8) & 0x7fff) - EXTENDED_BIAS - 63));
  const kind = compressed ? tag(b, at + 18) : "NONE";
  if (!channels || channels > MAX_CHANNELS || (bits !== 16 && bits !== 24) || !(rate > 0 && rate <= MAX_RATE)) return null;
  if (kind !== LITTLE_ENDIAN && !BIG_ENDIAN.includes(kind)) return null;
  return { channels, frames, bits, rate, little: kind === LITTLE_ENDIAN };
}

function wav(c: Common, pcm: Uint8Array): Uint8Array {
  const width = c.bits / 8, block = width * c.channels;
  const out = new Uint8Array(WAV_HEADER + pcm.length + (pcm.length & 1));
  const view = new DataView(out.buffer);
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i); };
  text(0, "RIFF");
  view.setUint32(4, out.length - 8, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, c.channels, true);
  view.setUint32(24, c.rate, true);
  view.setUint32(28, c.rate * block, true);
  view.setUint16(32, block, true);
  view.setUint16(34, c.bits, true);
  text(36, "data");
  view.setUint32(40, pcm.length, true);
  if (c.little) out.set(pcm, WAV_HEADER);
  else for (let i = 0; i < pcm.length; i += width) for (let k = 0; k < width; k++) out[WAV_HEADER + i + k] = pcm[i + width - 1 - k]!;
  return out;
}

/** The WAV bytes of an AIFF file, or null when it is not one this can read. */
export function aiffToWav(b: Uint8Array): Uint8Array | null {
  if (b.length < 12 || tag(b, 0) !== "FORM" || (tag(b, 8) !== "AIFF" && tag(b, 8) !== "AIFC")) return null;
  const compressed = tag(b, 8) === "AIFC";
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let format: Common | null = null;
  let data: Uint8Array | null = null;
  // Every step moves at least the 8 bytes of a chunk header, so the walk ends.
  for (let at = 12; at + 8 <= b.length; ) {
    const name = tag(b, at), size = view.getUint32(at + 4), body = at + 8;
    const here = Math.min(size, b.length - body); // a cut file keeps what it has
    if (name === "COMM") {
      format = common(b, view, body, here, compressed);
      if (!format) return null;
    } else if (name === "SSND" && here >= 8) {
      data = b.subarray(body + 8 + view.getUint32(body), body + here); // past the offset and block size fields
    }
    at = body + size + (size & 1);
  }
  if (!format || !data) return null;
  const block = (format.bits / 8) * format.channels;
  const length = Math.min(format.frames, Math.floor(data.length / block)) * block;
  return length ? wav(format, data.subarray(0, length)) : null;
}
