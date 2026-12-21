// The voice trace (T-877, docs/plans/barge-in-root-t877.md section 2 "What to log"): `traceInfo` logs one `[barge] …` line always;
// with localStorage `cm.voice.debug` = "1", `traceTick` also keeps a 10 Hz trace of the talk-over detector (mic level, reply level,
// speech probability, step) in a 30 s ring buffer, read with `voiceTrace()` (also on `window.voiceTrace` in the browser console).

export const TRACE_KEY = "cm.voice.debug";
/** At most one tick is kept per this many ms (10 Hz). */
export const TRACE_TICK_MS = 100;
/** The ring buffer holds this much of the latest trace. */
export const TRACE_SPAN_MS = 30_000;
/** Info lines kept (each reply logs a few). */
export const TRACE_INFOS = 200;

export interface TraceTick { t: number; rms: number; play: number; prob: number | null; step: string }
export interface TraceInfo { t: number; event: string; data: Record<string, unknown> }

/** A fixed-size buffer that drops its oldest item when full. */
export function createRing<T>(size: number) {
  const items: T[] = [];
  let start = 0;
  return {
    push(item: T): void {
      if (items.length < size) items.push(item);
      else { items[start] = item; start = (start + 1) % size; }
    },
    /** Oldest first. */
    list: (): T[] => [...items.slice(start), ...items.slice(0, start)],
    clear(): void { items.length = 0; start = 0; },
  };
}

/** True when the owner turned the trace on in this browser. */
export function traceOn(): boolean {
  try {
    return globalThis.localStorage?.getItem(TRACE_KEY) === "1";
  } catch {
    return false; // storage blocked (private mode, sandboxed frame): the trace stays off
  }
}

const ticks = createRing<TraceTick>(TRACE_SPAN_MS / TRACE_TICK_MS);
const infos = createRing<TraceInfo>(TRACE_INFOS);
let lastTick = -Infinity;

/** One detector tick; kept only with the debug flag on, and at most every TRACE_TICK_MS. */
export function traceTick(tick: TraceTick): void {
  if (tick.t - lastTick < TRACE_TICK_MS || !traceOn()) return;
  lastTick = tick.t;
  ticks.push(tick);
}

/** One event (`open`, `mic ended`, `reply` …): logged as `[barge] <event>` and kept for `voiceTrace()`. */
export function traceInfo(event: string, data: Record<string, unknown> = {}, t: number = Date.now()): void {
  console.info(`[barge] ${event}`, data);
  infos.push({ t, event, data });
}

/** The kept trace, oldest first. */
export const voiceTrace = (): { ticks: TraceTick[]; infos: TraceInfo[] } => ({ ticks: ticks.list(), infos: infos.list() });

/** Empties the trace (tests, and a fresh talk-over test). */
export function resetTrace(): void {
  ticks.clear();
  infos.clear();
  lastTick = -Infinity;
}

if (typeof window !== "undefined") (window as unknown as { voiceTrace?: typeof voiceTrace }).voiceTrace = voiceTrace;
