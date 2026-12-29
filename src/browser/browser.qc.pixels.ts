import { pixelBytes, pngRows } from "../proofs/proofs.crop.ts";

// Contrast of texts over a picture or a gradient, which neither the page nor axe-core can tell: read from the picture of the
// view. The text's colour is compared with the pixels right around its letters. In doubt nothing is said to be a fault.

export interface PictureText {
  /** The same for one element in both themes. */
  id: string;
  name: string;
  text: string;
  /** Left, top, width and height of its biggest line on the screen. */
  box: [number, number, number, number];
  ink: [number, number, number];
  /** The contrast it needs. */
  need: number;
  /** A shadow may make weak letters readable, so then it is never called a fault. */
  shadow: boolean;
}
export interface PictureVerdicts {
  weak: { text: PictureText; ratio: number }[];
  unsure: PictureText[];
}

/** Room around the line, so the letters at its edge have pixels around them too. */
const MARGIN = 3;
/** A pixel this close to the text's colour in every channel is taken for a letter. */
const NEAR = 32;
/** Letters cover far less of their line than this; more of the text's colour is the picture itself. */
const ALL_INK = 0.6;
const SOME_INK = 0.02;
/** Half a stroke is thinner than this part of the line's height; what is thicker is picture in the text's colour. */
const STROKE = 6;
/** The edge of a letter is mixed with the picture: pixels this far from it are the picture. */
const RING = [2, 3] as const;
const RING_MIN = 20;
const CLEAR = 0.75;

const linear = Array.from({ length: 256 }, (_, v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
const light = (r: number, g: number, b: number) => 0.2126 * linear[r]! + 0.7152 * linear[g]! + 0.0722 * linear[b]!;

/** How far each pixel is from the nearest marked one, up to `far`. */
function distances(marked: Uint8Array, width: number, far: number): Uint8Array {
  const d = marked.map((v) => (v ? 0 : far));
  const pass = (i: number, x: number, row: number, side: number) => {
    const near = (at: number, inside: boolean) => (inside && at >= 0 && at < d.length ? d[at]! + 1 : far);
    d[i] = Math.min(d[i]!, near(i + side, x + side >= 0 && x + side < width), near(i + row, true), near(i + row - 1, x > 0), near(i + row + 1, x < width - 1));
  };
  for (let i = 0; i < d.length; i++) pass(i, i % width, -width, -1);
  for (let i = d.length - 1; i >= 0; i--) pass(i, i % width, width, 1);
  return d;
}

/** The middle contrast of the pixels around the letters and how many of them are too weak; null when it cannot be told. */
export function around(rgb: Uint8Array, width: number, t: Pick<PictureText, "ink" | "need">): { ratio: number; weak: number } | null {
  const count = rgb.length / 3;
  const ink = new Uint8Array(count);
  let inked = 0;
  for (let i = 0; i < count; i++) if ([0, 1, 2].every((c) => Math.abs(rgb[i * 3 + c]! - t.ink[c]!) <= NEAR)) inked += ink[i] = 1;
  if (inked < count * SOME_INK) return null;
  const all = inked > count * ALL_INK;
  if (!all) {
    const thick = Math.min(255, Math.max(4, Math.ceil(count / width / STROKE)));
    const solid = distances(ink.map((v) => 1 - v), width, thick).filter((v) => v === thick).length;
    if (solid > count * SOME_INK) return null; // letters on it cannot be seen at all, and the ring would only tell of the others
  }
  const d = all ? null : distances(ink, width, RING[1] + 1);
  const own = light(...t.ink);
  const ratios: number[] = [];
  for (let i = 0; i < count; i++) {
    if (d && (d[i]! < RING[0] || d[i]! > RING[1])) continue;
    const back = light(rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!);
    ratios.push((Math.max(own, back) + 0.05) / (Math.min(own, back) + 0.05));
  }
  if (ratios.length < RING_MIN) return null;
  ratios.sort((a, b) => a - b);
  return { ratio: ratios[ratios.length >> 1]!, weak: ratios.filter((r) => r < t.need).length / ratios.length };
}

/** Judges the texts on the picture `file` of a view that is `viewWidth` px wide; the picture is `pictureWidth` wide, more on a sharp screen. */
export async function judgeOnPicture(file: string, viewWidth: number, texts: PictureText[], pictureWidth = viewWidth): Promise<PictureVerdicts> {
  if (!texts.length) return { weak: [], unsure: [] };
  const png = Buffer.from(await Bun.file(file).arrayBuffer());
  const bpp = pixelBytes(png);
  const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  if ((bpp !== 3 && bpp !== 4) || png[24] !== 8 || Math.abs(width - pictureWidth) >= 1) return { weak: [], unsure: texts };
  const parts = texts.map((text) => {
    const [x, y, w, h] = text.box.map((v) => (v * width) / viewWidth) as PictureText["box"];
    const [left, top] = [Math.max(0, Math.floor(x) - MARGIN), Math.max(0, Math.floor(y) - MARGIN)];
    const [right, bottom] = [Math.min(width, Math.ceil(x + w) + MARGIN), Math.min(height, Math.ceil(y + h) + MARGIN)];
    return { text, left, top, right, bottom, rgb: new Uint8Array(Math.max(0, right - left) * Math.max(0, bottom - top) * 3) };
  });
  let y = 0;
  for (const row of pngRows(png, bpp, Math.max(...parts.map((p) => p.bottom)))) {
    for (const p of parts) {
      if (y < p.top || y >= p.bottom) continue;
      let to = (y - p.top) * (p.right - p.left) * 3;
      for (let x = p.left; x < p.right; x++) for (let c = 0; c < 3; c++) p.rgb[to++] = row[x * bpp + c]!;
    }
    y++;
  }
  const out: PictureVerdicts = { weak: [], unsure: [] };
  for (const p of parts) {
    const seen = around(p.rgb, p.right - p.left, p.text);
    if (seen && seen.weak >= CLEAR && !p.text.shadow) out.weak.push({ text: p.text, ratio: seen.ratio });
    else if (!seen || seen.weak > 1 - CLEAR) out.unsure.push(p.text);
  }
  return out;
}
