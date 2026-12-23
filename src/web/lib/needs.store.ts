import { useCallback, useSyncExternalStore } from "react";
import type { NeedsView } from "../../needs/needs.types.ts";
import { getJson } from "./api.client.ts";
import { getSession } from "./api.write.ts";
import type { ManagersSocket } from "./managers.socket.ts";
import { startVisiblePoll, type PollDoc, type PollTimers } from "./poll.visible.ts";
import { useManagersSocket } from "./use.managers.ts";

// The page's one copy of the "Needs you" list: every badge, title and count reads it, so they show the same number. It is read again on a
// `work` or browser event, on reconnect and when the tab becomes visible. It polls only while no event can arrive: the socket is down,
// the last read failed, or the dashboard is read-only.

export const NEEDS_PATH = "/api/needs";
export const NEEDS_POLL_MS = 5000;

export interface NeedsState {
  /** The last list that could be read; null before the first. */
  view: NeedsView | null;
  /** The one number; 0 before the first read. */
  count: number;
  /** Why the last read failed; the list shown is then the one of `view.at`. */
  error: Error | null;
  /** The list is as the host has it now. False: say "as of" with `view.at`. */
  fresh: boolean;
  /** Nothing waits, and that is known: fresh, every source read, count 0. */
  allClear: boolean;
}

/** Injection points for tests; the app uses the defaults. */
export interface NeedsStoreDeps { fetch?: () => Promise<NeedsView | { hostDown: true; error?: string }>; doc?: PollDoc; timers?: PollTimers; readOnly?: () => boolean }

const EMPTY: NeedsState = { view: null, count: 0, error: null, fresh: false, allClear: false };
let state = EMPTY;
let up = false;
let running: { load: () => Promise<void>; stop: () => void } | null = null;
const listeners = new Set<() => void>();
const workListeners = new Set<(managerIds: string[]) => void>();

function publish(view: NeedsView | null, error: Error | null): void {
  const fresh = view !== null && error === null && up;
  const next: NeedsState = { view, count: view?.count ?? 0, error, fresh, allClear: fresh && view.count === 0 && view.partial.length === 0 };
  if (JSON.stringify([next.view, next.error?.message, next.fresh]) === JSON.stringify([state.view, state.error?.message, state.fresh])) return;
  state = next;
  listeners.forEach((fn) => fn());
}

/** Starts the reads for the first subscriber and stops them with the last. */
export function subscribeNeeds(socket: ManagersSocket, listener: () => void, deps: NeedsStoreDeps = {}): () => void {
  listeners.add(listener);
  running ??= start(socket, deps);
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    running?.stop();
    running = null;
    state = EMPTY;
  };
}

function start(socket: ManagersSocket, deps: NeedsStoreDeps): NonNullable<typeof running> {
  const doc = deps.doc ?? document;
  const readOnly = deps.readOnly ?? (() => getSession()?.token === null);
  const fetchView = deps.fetch ?? (() => getJson<NeedsView | { hostDown: true; error?: string }>(NEEDS_PATH));
  let live = true;
  let reading: Promise<void> | null = null;
  let again = false;
  up = socket.you !== null; // a socket that connected before the first subscriber tells no more

  async function once(): Promise<void> {
    try {
      const r = await fetchView();
      if (!live) return;
      if ("hostDown" in r) publish(state.view, new Error(r.error ?? "The host is not running"));
      else publish(r, null);
    } catch (err) {
      if (live) publish(state.view, err instanceof Error ? err : new Error(String(err)));
    }
  }
  /** One read at a time; a change during a read is followed by one more. */
  const load = (): Promise<void> => {
    if (reading) {
      again = true;
      return reading;
    }
    return (reading = (async () => {
      do {
        again = false;
        await once();
      } while (again && live);
    })().finally(() => { reading = null; }));
  };

  const onVisible = () => { if (doc.visibilityState === "visible") void load(); };
  doc.addEventListener("visibilitychange", onVisible);
  const offs = [
    socket.on("work", (e: { managerIds: string[] }) => { void load(); workListeners.forEach((fn) => fn(e.managerIds)); }),
    socket.on("bevent", () => void load()),
    socket.on("connection", (e: { up: boolean }) => {
      up = e.up;
      publish(state.view, state.error);
      if (up) void load();
    }),
  ];
  const stopPoll = startVisiblePoll(() => (!up || state.error || readOnly() ? load() : undefined), NEEDS_POLL_MS, doc, deps.timers);
  void load();
  return { load, stop: () => { live = false; doc.removeEventListener("visibilitychange", onVisible); offs.forEach((off) => off()); stopPoll(); } };
}

export const getNeeds = (): NeedsState => state;

/** The shared list. The first mount starts the reads, the last unmount ends them. */
export function useNeeds(): NeedsState {
  const socket = useManagersSocket();
  const subscribe = useCallback((fn: () => void) => subscribeNeeds(socket, fn), [socket]);
  return useSyncExternalStore(subscribe, getNeeds, getNeeds);
}

/** Reads the list now (after an answer, an Undo, a snooze); settles when it is there. A no-op while nothing shows it. */
export const refreshNeeds = (): Promise<void> => running?.load() ?? Promise.resolve();

/**
 * For an effect: calls `fn` when work changed, with the chats it changed for (none = no chat in particular). Events arrive while a
 * `useNeeds()` is mounted, which the app's badge always is. Returns the way to stop.
 */
export function onWork(fn: (managerIds: string[]) => void): () => void {
  workListeners.add(fn);
  return () => void workListeners.delete(fn);
}
