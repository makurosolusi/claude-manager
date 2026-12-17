import { createHash } from "node:crypto";
import type { StoredSession } from "./browser.registry.ts";

// Loop detector: the 4th identical call (verb and arguments) in a session with no page change in between is refused.
// The session file keeps only a hash per call and a count, never an argument; any page change clears them.

/** The call that makes the refusal: this many identical calls, the last one is not run. */
export const LOOP_LIMIT = 4;
/** A gap longer than this between calls ends the streak, so a slow, deliberate poll is not a loop. */
export const LOOP_WINDOW_MS = 60_000;
const MAX_KEYS = 32;
const KEY_LEN = 16;

/** The counts kept in the session file. */
export interface LoopState {
  /** When the last counted call ran. */
  at: number;
  /** Calls since the last page change, by call key. */
  n: Record<string, number>;
}

/** The key of one call: its verb and arguments; typed text never counts (a fill is its selector), and a screenshot's path varies. */
export function callKey(session: string, verb: string, args: string[]): string {
  return createHash("sha256").update([session, verb, ...args].join("\0")).digest("hex").slice(0, KEY_LEN);
}

/** Counts a call in the session record (under its lock); false when it is the one to refuse, and then nothing is counted. */
export function countCall(s: StoredSession, key: string, now: number): boolean {
  const live = s.loop && now - s.loop.at <= LOOP_WINDOW_MS && Object.keys(s.loop.n).length < MAX_KEYS ? s.loop : { at: now, n: {} };
  const seen = live.n[key] ?? 0;
  if (seen >= LOOP_LIMIT - 1) {
    s.loop = live;
    return false;
  }
  live.n[key] = seen + 1;
  live.at = now;
  s.loop = live;
  return true;
}

/** How many times the call has run since the last change. */
export const callCount = (s: StoredSession, key: string): number => s.loop?.n[key] ?? 0;

/** A page change, or the owner handing the page back, clears every count. */
export const resetLoop = (s: StoredSession): void => void (s.loop = null);
