import { useEffect, useSyncExternalStore } from "react";
import type { SleepState } from "../../server/policy.types.ts";
import { getJson } from "./api.client.ts";
import { type PollDoc, startVisiblePoll } from "./poll.visible.ts";
import { useManagersSocket } from "./use.managers.ts";
import type { ManagersSocket } from "./managers.socket.ts";

/** Fallback refresh of the shared sleep state when no `sleep` event reaches the page. */
export const SLEEP_POLL_MS = 30_000;
export const SLEEP_PATH = "/api/policy/sleep";

/** What the page knows: the last state read (null until the first read) and whether the latest read failed. */
export interface SleepSnap { state: SleepState | null; failed: boolean }

// One store for the whole page: the header button, the strip and the night theme read the same state.
let snap: SleepSnap = { state: null, failed: false };
const listeners = new Set<() => void>();
let issued = 0;
let applied = 0;

const publish = (next: SleepSnap) => { snap = next; listeners.forEach((fn) => fn()); };

/** Current snapshot (stable between changes, as `useSyncExternalStore` needs). */
export const getSleepSnap = (): SleepSnap => snap;
/** Adds a change listener; returns the remove function. */
export const subscribeSleep = (fn: () => void): (() => void) => { listeners.add(fn); return () => void listeners.delete(fn); };

/** Reads the state again. A read that finishes after a newer one is dropped, so a slow answer never undoes a fresh one. */
export async function refreshSleep(read: () => Promise<SleepState> = () => getJson<SleepState>(SLEEP_PATH)): Promise<void> {
  const mine = ++issued;
  try {
    const state = await read();
    if (mine < applied) return;
    applied = mine;
    publish({ state, failed: false });
  } catch (e) {
    console.warn(`sleep state: ${e instanceof Error ? e.message : String(e)}`);
    if (mine >= applied) publish({ state: snap.state, failed: true });
  }
}

/** Resets the store (tests). */
export function resetSleepStore(): void { issued = 0; applied = 0; snap = { state: null, failed: false }; }

type Source = Pick<ManagersSocket, "on">;
/** The window and document the feed listens on (injectable for tests). */
interface FeedEnv { win: Pick<Window, "addEventListener" | "removeEventListener">; doc: PollDoc }

/** Keeps the store fresh: an immediate read, again on every `sleep` event, every SLEEP_POLL_MS while visible, and when the tab gets focus. Returns the stop function. */
export function startSleepFeed(socket: Source, read?: () => Promise<SleepState>, env: FeedEnv = { win: window, doc: document }): () => void {
  const load = () => void refreshSleep(read);
  load();
  const offEvent = socket.on("sleep", load);
  const stopPoll = startVisiblePoll(load, SLEEP_POLL_MS, env.doc);
  env.win.addEventListener("focus", load);
  return () => { offEvent(); stopPoll(); env.win.removeEventListener("focus", load); };
}

let users = 0;
let stopFeed: (() => void) | null = null;

/** The shared sleep state; the first user starts the feed, the last one stops it. `state` is null until the first read. */
export function useSleep(): SleepSnap {
  const socket = useManagersSocket();
  useEffect(() => {
    if (users++ === 0) stopFeed = startSleepFeed(socket);
    return () => { if (--users === 0) { stopFeed?.(); stopFeed = null; } };
  }, [socket]);
  return useSyncExternalStore(subscribeSleep, getSleepSnap, getSleepSnap);
}
