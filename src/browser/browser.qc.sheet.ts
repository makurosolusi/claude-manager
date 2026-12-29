import { pixelBytes, pixels, pngOf, pngRows } from "../proofs/proofs.crop.ts";

// The one small picture of `browser qc`: every view of a run side by side, a row for each theme. It is made to be read by
// an agent, so its size is counted in the tokens such a picture costs.

/** A picture costs one token for each patch of this many pixels squared, also a part of one. */
const PATCH = 28;
const MAX_TOKENS = 1600;
/** A longer side would be made smaller before it is read. */
const MAX_SIDE = 1568;
const GAP = 8;
const GREY = 128;
const JPEG_QUALITY = 85;

export const pictureTokens = (width: number, height: number): number => Math.ceil(width / PATCH) * Math.ceil(height / PATCH);

interface Size { width: number; height: number }

/** Every view as high as the others, as high as the token limit allows, and never bigger than it was. */
export function sheetLayout(sizes: Size[], rows: number): { height: number; widths: number[]; full: Size } {
  for (let height = Math.min(...sizes.map((s) => s.height)); ; height--) {
    const widths = sizes.map((s) => Math.max(1, Math.round((s.width / s.height) * height)));
    const full = { width: widths.reduce((sum, w) => sum + w + GAP, -GAP), height: rows * (height + GAP) - GAP };
    const fits = pictureTokens(full.width, full.height) <= MAX_TOKENS && Math.max(full.width, full.height) <= MAX_SIDE;
    if (fits || height <= 1) return { height, widths, full };
  }
}

/** Puts the pictures (one row for each theme, the same sizes in each) on one JPEG; says what it costs to look at. */
export async function writeSheet(rows: string[][], path: string): Promise<{ path: string; tokens: number }> {
  const files = await Promise.all(rows.map((row) => Promise.all(row.map(async (file) => new Uint8Array(await Bun.file(file).arrayBuffer())))));
  const sizes = await Promise.all(files[0]!.map((bytes) => new Bun.Image(bytes).metadata()));
  const { height, widths, full } = sheetLayout(sizes, rows.length);
  const small = await Promise.all(files.map((row) => Promise.all(row.map((bytes, i) => new Bun.Image(bytes).resize(widths[i]!, height, { fit: "fill" }).png().bytes()))));
  const like = (await pixels(new Uint8Array(small[0]![0]!))).png;
  const bpp = pixelBytes(Buffer.from(like));
  if (!bpp) throw new Error("the pictures of the views cannot be put together");
  const stride = full.width * bpp + 1;
  const sheet = Buffer.alloc(stride * full.height, GREY);
  for (let y = 0; y < full.height; y++) sheet[y * stride] = 0; // no filter
  small.forEach((row, r) => {
    let x = 0;
    row.forEach((png, i) => {
      if (pixelBytes(Buffer.from(png)) !== bpp) throw new Error("the pictures of the views are of different kinds");
      let y = r * (height + GAP);
      for (const line of pngRows(png, bpp, height)) sheet.set(line, y++ * stride + 1 + x * bpp);
      x += widths[i]! + GAP;
    });
  });
  await Bun.write(path, await new Bun.Image(pngOf(like, full.width, full.height, sheet)).jpeg({ quality: JPEG_QUALITY }).bytes());
  return { path, tokens: pictureTokens(full.width, full.height) };
}
