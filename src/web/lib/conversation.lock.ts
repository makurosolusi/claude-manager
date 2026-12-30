import { useSyncExternalStore } from "react";

// Who holds the mic in this tab: a conversation (conversation.loop.ts) or a plain mic recording (mic.button.tsx). Each button is disabled
// while the other holds it, so the two never record at once.

let conv = false;
type PlainMic = "dictation" | "note";
const plain = new Map<symbol, PlainMic>(); // one per plain mic that records or asks for the mic (several composers can be open)
const subs = new Set<() => void>();
const notify = () => subs.forEach((f) => f());
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

/** Marks a conversation as running (or not) in this tab. */
export function setConversationOn(v: boolean): void { if (conv !== v) { conv = v; notify(); } }
/** True while a conversation runs in this tab (the plain mic stays off meanwhile). */
export const useConversationOn = (): boolean => useSyncExternalStore(subscribe, () => conv, () => false);

/** Marks a plain mic as busy until the returned release runs. */
export function holdPlainMic(what: PlainMic = "dictation"): () => void {
  const key = Symbol("plain-mic");
  plain.set(key, what);
  notify();
  return () => { if (plain.delete(key)) notify(); };
}
/** Non-hook reads of the conversation and plain mic flags, for code outside React (the build watcher). */
export const isConversationOn = (): boolean => conv;
export const isPlainMicBusy = (): boolean => plain.size > 0;
/** True while a dictation is open here; a note recording is not one. */
export const isDictating = (): boolean => [...plain.values()].includes("dictation");
/** Calls `fn` on every change of who holds the mic; returns what ends that. */
export const onMicLock: (fn: () => void) => () => void = subscribe;
/** True while a plain mic records or asks for the mic (the Conversation button stays off meanwhile). */
export const usePlainMicBusy = (): boolean => useSyncExternalStore(subscribe, () => plain.size > 0, () => false);
