import { normCmd } from "./watchdog.detect.ts";
import type { TraceEvent } from "./worker.trace.ts";

// Waste detection from a worker's trace: tokens spent on calls that could not tell the worker anything new. Pure.
// Only `polling` (a Bash command run again with no edit since its last run; a full-suite re-run with no edit is one too).
// Calibration on 69 real worker transcripts (19.1M work tokens, 2026-12-12): polling 0.1%, a file re-read 4+ times with
// no edit 0% (the most any file was read was 3 times), so the `reread` and `fulltest` kinds are cut (plan §10.23).
// A request's work is split evenly over the calls it made, each request counted once.

/** Requests remembered per worker; older ones are dropped (their waste is then undercounted, never invented). */
const REQUESTS_MAX = 5000;

export interface WasteState {
  /** Per request id: its work tokens and how many calls it made. */
  requests: Map<string, { work: number; calls: number }>;
  /** Request ids of the polling calls. */
  hits: string[];
  /** Normalized command → the edit count when it last ran. */
  lastBash: Map<string, number>;
  edits: number;
  /** Request of the usage event just before (the events of one entry are in order). */
  current: string | null;
}

export const newWasteState = (): WasteState => ({ requests: new Map(), hits: [], lastBash: new Map(), edits: 0, current: null });

/** Feeds trace events (oldest first) into the state. */
export function observeWaste(s: WasteState, events: TraceEvent[]): void {
  for (const e of events) {
    if (e.kind === "usage") {
      const r = s.requests.get(e.id);
      s.requests.set(e.id, { work: Math.max(r?.work ?? 0, e.work), calls: r?.calls ?? 0 });
      s.current = e.id;
      if (s.requests.size > REQUESTS_MAX) s.requests.delete(s.requests.keys().next().value!);
    } else if (e.kind === "call") {
      const req = s.current ? s.requests.get(s.current) : undefined;
      if (req) req.calls++;
      if (e.edit) s.edits++;
      else if (e.name === "Bash" && e.cmd) {
        const key = normCmd(e.cmd);
        if (s.lastBash.get(key) === s.edits && s.current) s.hits.push(s.current);
        s.lastBash.set(key, s.edits);
      }
    }
  }
}

/** Wasted work tokens: each polling call takes an even share of its request's work. */
export function wastedTokens(s: WasteState): number {
  let sum = 0;
  for (const id of s.hits) {
    const r = s.requests.get(id);
    if (r) sum += Math.round(r.work / Math.max(1, r.calls));
  }
  return sum;
}
