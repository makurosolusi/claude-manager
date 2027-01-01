import { useSyncExternalStore } from "react";

// "Hai manager" (T-2760, docs/plans/wake-call-t2760.md): the app's one listener for the call. It lives across pages.

/**
 * `waiting`: listens for the call. `called`: heard it, his sentence is awaited or recorded. `aside`: the mic button, a note or a
 * Conversation has the microphone; it comes back by itself. `elsewhere`: another tab listens. `click`: after a reload the browser
 * wants one click first. `failed`: `note` says why.
 */
export type WakeState = "off" | "starting" | "waiting" | "called" | "writing" | "sending" | "aside" | "elsewhere" | "click" | "failed";
export interface Wake {
  /** He switched it on, in this browser. */
  on: boolean;
  state: WakeState;
  /** What he must know (a blocked microphone, words that were not sent), already in the page's language. */
  note: { text: string; href: string | null } | null;
}

const OFF: Wake = { on: false, state: "off", note: null };
const subs = new Set<() => void>();
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
const snap: Wake = OFF;
export const getWake = (): Wake => snap;
export const useWake = (): Wake => useSyncExternalStore(subscribe, getWake, () => OFF);
/** On or off; must run inside the click. */
export function toggleWake(): void {}
export function dismissWakeNote(): void {}
