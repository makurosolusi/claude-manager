import { useEffect, useRef } from "react";
import { decoderFor } from "./use.browser.canvas.ts";

/** The picture has to be one flat colour this long to count as a blank page. */
export const FLAT_MS = 5000;
/** How often the newest picture is looked at. */
const TICK_MS = 1000;
/** The picture is shrunk to this many pixels a side before it is looked at. */
const GRID = 16;
/** Colours this close (per channel, 0 to 255) count as the same: JPEG noise on a white page. */
export const FLAT_SPREAD = 8;

/** True when every pixel of an RGBA list is within FLAT_SPREAD of the first one in each colour channel. */
export function isFlat(rgba: ArrayLike<number>): boolean {
  if (rgba.length < 4) return false;
  for (let i = 4; i < rgba.length; i += 4) {
    for (let c = 0; c < 3; c++) if (Math.abs(rgba[i + c]! - rgba[c]!) > FLAT_SPREAD) return false;
  }
  return true;
}

/** Remembers since when the picture has been flat. */
export class FlatWatch {
  private since: number | null = null;

  /** One look at the picture. */
  look(flat: boolean, now: number): void {
    if (!flat) this.since = null;
    else if (this.since === null) this.since = now;
  }

  /** True once the picture has been flat for FLAT_MS. */
  blank(now: number): boolean { return this.since !== null && now - this.since >= FLAT_MS; }
}

/** Tells `onBlank` (true / false, only on a change) when the live picture of `id` has been one flat colour for FLAT_MS. */
export function useBlankWatch(id: string, on: boolean, onBlank: ((blank: boolean) => void) | undefined): void {
  const cb = useRef(onBlank);
  cb.current = onBlank;
  useEffect(() => {
    if (!on) return;
    const watch = new FlatWatch();
    const grid = document.createElement("canvas");
    grid.width = grid.height = GRID;
    const ctx = grid.getContext("2d", { willReadFrequently: true });
    let told = false;
    // Looks at the newest picture once a tick; a still page sends no new frames, so the same one is judged again.
    const tick = () => {
      const now = Date.now();
      const last = decoderFor(id).last;
      if (ctx && last) {
        ctx.drawImage(last.bitmap, 0, 0, GRID, GRID);
        watch.look(isFlat(ctx.getImageData(0, 0, GRID, GRID).data), now);
      }
      const b = watch.blank(now);
      if (b !== told) { told = b; cb.current?.(b); }
    };
    const timer = setInterval(tick, TICK_MS);
    return () => { clearInterval(timer); if (told) cb.current?.(false); };
  }, [id, on]);
}
