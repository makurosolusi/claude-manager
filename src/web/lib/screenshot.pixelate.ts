// Pixelate a region of RGBA pixels in place, to hide secrets in a screenshot. Pure, so it is testable without a canvas.

import type { Rect } from "@/lib/screenshot.annotate.ts";

type Pixels = { data: Uint8ClampedArray; width: number; height: number };

/** Block size for a region: coarse enough that text cannot be read back. */
export const blockFor = (r: Rect): number => Math.max(8, Math.round(Math.min(r.w, r.h) / 6));

/** Replaces each `block`-square cell inside `r` with its average colour. */
export function pixelate(img: Pixels, r: Rect, block: number = blockFor(r)): void {
  const x0 = Math.max(0, Math.floor(r.x)), y0 = Math.max(0, Math.floor(r.y));
  const x1 = Math.min(img.width, Math.ceil(r.x + r.w)), y1 = Math.min(img.height, Math.ceil(r.y + r.h));
  const b = Math.max(1, Math.floor(block));
  for (let by = y0; by < y1; by += b) {
    for (let bx = x0; bx < x1; bx += b) {
      const ex = Math.min(bx + b, x1), ey = Math.min(by + b, y1);
      const sum = [0, 0, 0, 0];
      for (let y = by; y < ey; y++) for (let x = bx; x < ex; x++) for (let c = 0; c < 4; c++) sum[c]! += img.data[(y * img.width + x) * 4 + c]!;
      const n = (ex - bx) * (ey - by);
      for (let y = by; y < ey; y++) for (let x = bx; x < ex; x++) for (let c = 0; c < 4; c++) img.data[(y * img.width + x) * 4 + c] = Math.round(sum[c]! / n);
    }
  }
}
