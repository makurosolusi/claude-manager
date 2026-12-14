import { useEffect, useState, type RefObject } from "react";

/** Fixed chip width on a desktop strip (Tailwind `w-48`), in px. */
export const CHIP_W = 192;
/** A bot folds into its 44px face on a phone (Tailwind `size-11`), in px. */
export const FACE_W = 44;
/** Gap between chips (Tailwind `gap-2`), in px. */
export const CHIP_GAP = 8;
/** Room for the "+N more" chip, in px (two digits: "+12 more"). */
export const MORE_W = 88;
/** Below this viewport width (Tailwind `sm`) bots are faces only. */
const PHONE_MAX = 639;

/** How many of the chips (widths in px, in order) fit in `avail` px; reserves room for the "+N more" chip whenever any chip is left out. */
export function fitCount(avail: number, widths: readonly number[], gap = CHIP_GAP, moreW = MORE_W): number {
  const n = widths.length;
  const all = widths.reduce((sum, w) => sum + w, 0) + gap * Math.max(0, n - 1);
  if (all <= avail) return n;
  let used = moreW;
  let k = 0;
  for (const w of widths) {
    used += gap + w;
    if (used > avail) break;
    k += 1;
  }
  return k;
}

/** True on a phone-width viewport, where bot chips are faces only. */
export function usePhone(): boolean {
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const mq = matchMedia(`(max-width: ${PHONE_MAX}px)`);
    const sync = () => setPhone(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  return phone;
}

/**
 * How many chips of `widths` fit the width of the element behind `ref` (watched with a ResizeObserver).
 * Until it is measured (first paint, server render, no ResizeObserver) every chip shows.
 */
export function useFitCount(ref: RefObject<HTMLElement | null>, widths: readonly number[]): number {
  const [avail, setAvail] = useState<number | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[entries.length - 1]?.contentRect.width;
      if (typeof w === "number") setAvail(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return avail === null ? widths.length : fitCount(avail, widths);
}
