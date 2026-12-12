import type { TabMode } from "./tab.status.ts";

/** About 4 fps while the tab is visible; background tabs are throttled by the browser to about 1 fps, which is accepted. */
export const FRAME_MS = 250;

export interface LoopDeps {
  /** Draws one frame (`n` counts up from 0). */
  draw: (n: number) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
  /** A draw threw: the loop has stopped. Defaults to a console warning. */
  onError?: (e: unknown) => void;
}

const warn = (e: unknown) => console.warn(`tab status frame failed: ${e instanceof Error ? e.message : String(e)}`);

/** Starts the working animation: one frame now, then one per FRAME_MS via setTimeout. Returns stop. */
export function startFrames(d: LoopDeps): () => void {
  const set = d.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clear = d.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let n = 0;
  let handle: unknown = null;
  let stopped = false;
  const tick = () => {
    if (stopped) return;
    try { d.draw(n++); } catch (e) { stopped = true; (d.onError ?? warn)(e); return; }
    handle = set(tick, FRAME_MS);
  };
  tick();
  return () => { stopped = true; if (handle !== null) clear(handle); };
}

/** Animates only while "working" and motion is allowed; idle, needs and reduced motion draw one steady frame and schedule nothing. Returns stop. */
export function runTab(mode: TabMode, reduced: boolean, d: LoopDeps): () => void {
  if (mode === "working" && !reduced) return startFrames(d);
  try { d.draw(0); } catch (e) { (d.onError ?? warn)(e); }
  return () => {};
}
