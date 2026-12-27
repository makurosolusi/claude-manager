import { useCallback, useSyncExternalStore } from "react";
import type { NeedsView, OwnerQuestion } from "../../needs/needs.types.ts";
import { getJson } from "./api.client.ts";
import { getSession } from "./api.write.ts";
import { hostDownLoad } from "./host.down.ts";
import { call, ManagersApiError } from "./managers.client.ts";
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
  /** The last read worked and the socket is up, so the list is as the host has it now. False: say "as of" with `view.at`. */
  fresh: boolean;
  /** Nothing waited at the last read, and that read worked with every source; a dropped socket does not take this back. */
  allClear: boolean;
}

/** Injection points for tests; the app uses the defaults. */
interface NeedsHostDown { hostDown: true; error?: string; hostStoppedByOwner?: boolean }
export interface NeedsStoreDeps { fetch?: () => Promise<NeedsView | NeedsHostDown>; doc?: PollDoc; timers?: PollTimers; readOnly?: () => boolean }

const EMPTY: NeedsState = { view: null, count: 0, error: null, fresh: false, allClear: false };
let state = EMPTY;
let up = false;
let running: { load: () => Promise<void>; stop: () => void } | null = null;
const listeners = new Set<() => void>();
const workListeners = new Set<(managerIds: string[]) => void>();

function publish(view: NeedsView | null, error: Error | null): void {
  const fresh = view !== null && error === null && up;
  const allClear = view !== null && error === null && view.count === 0 && view.partial.length === 0;
  const next: NeedsState = { view, count: view?.count ?? 0, error, fresh, allClear };
  if (JSON.stringify([next.view, next.error?.message, next.fresh, next.allClear]) === JSON.stringify([state.view, state.error?.message, state.fresh, state.allClear])) return;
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
  const fetchView = deps.fetch ?? (() => getJson<NeedsView | NeedsHostDown>(NEEDS_PATH));
  let live = true;
  let reading: Promise<void> | null = null;
  let again = false;
  up = socket.you !== null; // a socket that connected before the first subscriber tells no more

  async function once(): Promise<void> {
    try {
      const r = await fetchView();
      if (!live) return;
      if ("hostDown" in r) publish(state.view, new ManagersApiError("GET", NEEDS_PATH, 503, hostDownLoad(NEEDS_PATH, r.error ?? ""), true, r.hostStoppedByOwner === true));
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

/** One write to /api/needs, then the list as it is now; a refusal (409 when somebody was first) also reads it again. */
async function write<T>(action: "answer" | "undo" | "snooze" | "finish", body: object): Promise<T> {
  try {
    return await call<T>("POST", `${NEEDS_PATH}/${action}`, body);
  } finally {
    void refreshNeeds();
  }
}

export interface OwnerAnswer { id: number; answer: string }
/** Sends his answers; the ones another device settled first are missing from `items`. The manager gets them after UNDO_ANSWER_MS. */
export const answerQuestions = (answers: readonly OwnerAnswer[]) => write<{ items: OwnerQuestion[] }>("answer", { answers: answers.map(({ id, answer }) => ({ id, answer })) });
export const undoAnswers = (ids: readonly number[]) => write<{ items: OwnerQuestion[] }>("undo", { ids });
/** Puts keys off until tonight or tomorrow, dismisses them until they change, or (null) brings them back; `until` is when they return. */
export const putOff = (keys: readonly string[], until: "tonight" | "tomorrow" | "dismiss" | null) => write<{ until: number | null }>("snooze", { keys, until });
export const closeFinished = (ids: readonly number[]) => write<{ batch: string; tasks: { title: string }[] }>("finish", { ids });
export const undoFinished = (batch: string) => write<{ batch: string }>("finish", { batch, undo: true });
/** How long the host holds an answer before the manager gets it. */
export const UNDO_ANSWER_MS = 5_000;

/**
 * For an effect: calls `fn` when work changed, with the chats it changed for (none = no chat in particular). Events arrive while a
 * `useNeeds()` is mounted, which the app's badge always is. Returns the way to stop.
 */
export function onWork(fn: (managerIds: string[]) => void): () => void {
  workListeners.add(fn);
  return () => void workListeners.delete(fn);
}
