import { useSyncExternalStore } from "react";

// The words that were heard and not sent (T-2469): one row at a time, in memory only. The timer lives here, so the row also ends
// while no chat is on screen.

export interface HeldRow { managerId: string; text: string; at: number; send(): void }

/** How long a row stays, and how long after the pointer or the focus left it. */
export const HELD_MS = 12_000;
export const HELD_LEFT_MS = 4_000;

export interface HeldClock { now(): number; set(f: () => void, ms: number): unknown; clear(t: unknown): void }
const REAL: HeldClock = { now: () => Date.now(), set: (f, ms) => setTimeout(f, ms), clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>) };
let clock = REAL;
/** For tests; without an argument the real clock again. */
export function setHeldClock(next: HeldClock = REAL): void {
  clock = next;
}

let row: HeldRow | null = null;
let until = 0;
let timer: unknown = null;
/** What keeps him on the row. It belongs to the element on screen, so a row that replaces another stays kept. */
const kept = new Set<"pointer" | "focus">();
const subs = new Set<() => void>();
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

function arm(): void {
  if (timer !== null) clock.clear(timer);
  timer = null;
  if (row && !kept.size) timer = clock.set(() => { timer = null; setHeld(null); }, Math.max(0, until - clock.now()));
}

export const getHeld = (): HeldRow | null => row;
export function setHeld(next: HeldRow | null): void {
  row = next;
  if (next) until = next.at + HELD_MS;
  else kept.clear();
  arm();
  subs.forEach((f) => f());
}

/** The pointer or the focus came onto the row, or left it. */
export function keepHeld(by: "pointer" | "focus", on: boolean): void {
  if (on) kept.add(by);
  else if (!kept.delete(by)) return;
  else if (!kept.size) until = Math.max(until, clock.now() + HELD_LEFT_MS);
  arm();
}

export function useHeld(managerId: string): HeldRow | null {
  const get = () => (row?.managerId === managerId ? row : null);
  return useSyncExternalStore(subscribe, get, get);
}

/** Sends the row of `managerId`'s chat. It is cleared first, so a second press finds nothing to send. */
export function sendHeld(managerId: string): void {
  const held = row;
  if (held?.managerId !== managerId) return;
  setHeld(null);
  held.send();
}

/** The row of any manager. */
export const useHeldAny = (): HeldRow | null => useSyncExternalStore(subscribe, getHeld, getHeld);
