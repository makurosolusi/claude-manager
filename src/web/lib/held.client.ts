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
/** What keeps the row: he is on it, or he is speaking and may be about to send it, or a brief sound over a reply is written down
 *  ("check"), which may be "Kirim.". It is not the row's own, so a row that replaces another stays kept. */
type Keeper = "pointer" | "focus" | "speech" | "check";
const kept = new Set<Keeper>();
/** The row that went out last, until there is another. */
let sent: { managerId: string; text: string; at: number } | null = null;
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
  sent = null;
  if (next) until = next.at + HELD_MS;
  else kept.clear();
  arm();
  subs.forEach((f) => f());
}

/** The pointer or the focus came onto the row, or left it; or he began to speak, or that is over. */
export function keepHeld(by: Keeper, on: boolean): void {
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
  sent = { managerId, text: held.text, at: clock.now() };
  held.send();
}

/** The words of the row that went out after `since`. */
export const sentSince = (managerId: string, since: number): string | null =>
  sent?.managerId === managerId && since < sent.at ? sent.text : null;

/** The row of any manager. */
export const useHeldAny = (): HeldRow | null => useSyncExternalStore(subscribe, getHeld, getHeld);
