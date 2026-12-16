// Event-loop lag watchdog: a frozen host main thread cannot say what blocked it, so the probe names the ticks that started last.

/** How often the drift probe runs. */
export const LAG_PROBE_MS = 1000;
/** A probe that fires this much later than scheduled means the main thread was blocked; quieter than this stays unlogged. */
export const LAG_LOG_OVER_MS = 5000;
/** How many of the most recently started ticks a lag line names. */
const RECENT_TICKS = 5;

const recent: { name: string; at: number }[] = [];
let clock: () => number = Date.now;

/** Notes that periodic tick `name` starts now; the lag line names the last few. Cheap: no I/O, a bounded array. */
export function markTick(name: string): void {
  recent.push({ name, at: clock() });
  if (recent.length > RECENT_TICKS) recent.shift();
}

/** The lag line for a probe that ran `gapMs` late, or null when it is within LAG_LOG_OVER_MS. */
export function lagLine(gapMs: number, now: number): string | null {
  if (gapMs <= LAG_LOG_OVER_MS) return null;
  const names = recent.map((t) => `${t.name} (${Math.round((now - t.at) / 1000)} s before this probe)`).join(", ") || "none marked";
  return `event loop blocked for ${Math.round(gapMs / 1000)} s (the probe is late by that much); last started ticks, oldest first: ${names}`;
}

/** One probe run: logs one line when this run came later than LAG_PROBE_MS + LAG_LOG_OVER_MS after the previous one, else nothing. */
export function lagProbe(log: (line: string) => void, now: () => number = Date.now): () => void {
  clock = now;
  let last = now();
  return () => {
    const t = now();
    const line = lagLine(t - last - LAG_PROBE_MS, t);
    last = t;
    if (line) log(line);
  };
}

/** Starts the probe. Returns the timer for `onStopping`. */
export function startLagWatch(log: (line: string) => void): ReturnType<typeof setInterval> {
  const timer = setInterval(lagProbe(log), LAG_PROBE_MS);
  timer.unref();
  return timer;
}

/** test-only: forgets the marked ticks and restores the real clock. */
export function resetLagForTest(): void {
  recent.length = 0;
  clock = Date.now;
}
