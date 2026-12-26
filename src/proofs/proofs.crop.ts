import { deflateSync, inflateSync } from "node:zlib";
import { CliError } from "../cli.error.ts";
import type { ProofArea } from "./proofs.types.ts";

// Cuts a part out of a picture. Bun.Image has no crop, so this cuts the rows of the PNG it writes.

const AREA_MIN = 40;
const SIGNATURE = 8;
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };

export interface Pixels {
  png: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
}

/** `bytes` as an upright PNG with its size. */
export async function pixels(bytes: Uint8Array<ArrayBuffer>): Promise<Pixels> {
  const png = new Uint8Array(await new Bun.Image(bytes).png().bytes());
  const head = new DataView(png.buffer, png.byteOffset);
  return { png, width: head.getUint32(16), height: head.getUint32(20) };
}

/** `area` cut down to what lies inside the picture; refused when too little is left. */
export function clampArea(a: ProofArea, width: number, height: number): ProofArea {
  const values = [a?.x, a?.y, a?.width, a?.height];
  if (!values.every(Number.isFinite)) throw new CliError("`area` needs the numbers x, y, width and height, in pixels of `after`. Nothing was shared.");
  const [left, top] = [Math.max(0, Math.round(a.x)), Math.max(0, Math.round(a.y))];
  const w = Math.min(width, Math.round(a.x + a.width)) - left;
  const h = Math.min(height, Math.round(a.y + a.height)) - top;
  if (w < AREA_MIN || h < AREA_MIN) throw new CliError(`\`area\` must cover at least ${AREA_MIN} px on each side of the ${width}x${height} picture. Nothing was shared.`);
  return { x: left, y: top, width: w, height: h };
}

const paeth = (a: number, b: number, c: number) => {
  const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

function chunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(Bun.hash.crc32(body), body.length + 4);
  return out;
}

/** The part `area` (already clamped) of a non-interlaced 8 or 16 bit PNG, as a PNG. */
export function cropPng(png: Uint8Array, area: ProofArea): Uint8Array<ArrayBuffer> {
  const file = Buffer.from(png.buffer, png.byteOffset, png.length);
  const data: Buffer[] = [];
  for (let at = SIGNATURE; at < file.length; at += file.readUInt32BE(at) + 12) {
    if (file.toString("latin1", at + 4, at + 8) === "IDAT") data.push(file.subarray(at + 8, at + 8 + file.readUInt32BE(at)));
  }
  const [width, depth, color, interlace] = [file.readUInt32BE(16), file[24]!, file[25]!, file[28]!];
  const channels = CHANNELS[color];
  if (!channels || depth < 8 || interlace) throw new CliError(`this picture cannot be cropped (PNG type ${color}, ${depth} bit). Share it without \`area\`. Nothing was shared.`);
  const bpp = (channels * depth) / 8;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(data));
  const out = Buffer.alloc((area.width * bpp + 1) * area.height); // each row starts with filter 0
  let prev = new Uint8Array(stride);
  let line = new Uint8Array(stride);
  // A row may be filtered against the one above, so every row down to the last wanted one is read.
  for (let y = 0; y < area.y + area.height; y++) {
    const start = y * (stride + 1);
    const filter = raw[start]!;
    for (let i = 0; i < stride; i++) {
      const left = i >= bpp ? line[i - bpp]! : 0;
      const up = prev[i]!;
      const predicted = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : paeth(left, up, i >= bpp ? prev[i - bpp]! : 0);
      line[i] = raw[start + 1 + i]! + predicted;
    }
    if (y >= area.y) out.set(line.subarray(area.x * bpp, (area.x + area.width) * bpp), (y - area.y) * (area.width * bpp + 1) + 1);
    [prev, line] = [line, prev];
  }
  const head = Buffer.from(file.subarray(16, 29));
  head.writeUInt32BE(area.width, 0);
  head.writeUInt32BE(area.height, 4);
  return new Uint8Array(Buffer.concat([file.subarray(0, SIGNATURE), chunk("IHDR", head), chunk("IDAT", deflateSync(out)), chunk("IEND", new Uint8Array())]));
}
