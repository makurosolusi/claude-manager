import { useCallback, useSyncExternalStore } from "react";
import type { ManagerRow } from "../../server/managers.types.ts";
import { forgetManagers, nextPollMs, onManagersRead, pollManagers, readManagers, rememberedManagers } from "./managers.list.shared.ts";
import type { ManagersSocket } from "./managers.socket.ts";
import { startVisiblePoll, type PollDoc, type PollTimers } from "./poll.visible.ts";
import { useManagersSocket } from "./use.managers.ts";
import { calmRow } from "./view.tab.allow.ts";

/** Host rows shared by the top-bar pill and the tab status; `null` until the first good read. When the host is down they stay, see `managersFailed`. */
export type StoreRows = readonly ManagerRow[] | null;

/** Injection points for tests; the app uses the defaults. */
export interface StoreDeps { fetchRows?: () => Promise<readonly ManagerRow[]>; doc?: PollDoc; timers?: PollTimers; pollMs?: number }

let rows: StoreRows = null;
/** The last read got no answer. */
let failed = false;
const listeners = new Set<() => void>();
let stop: (() => void) | null = null;
/** Those the poll runs for: `listeners` also holds some that only watch. */
let readers = 0;
/** Bumped by every patch and by the last unsubscribe: a response that started before it is stale and dropped. */
let gen = 0;

/** Notifies only when something differs, so an unchanged poll leaves the tab icon alone. */
const publish = (next: StoreRows, down = failed) => {
  const same = next === rows || (!!rows && !!next && JSON.stringify(rows) === JSON.stringify(next));
  if (same && down === failed) return;
  if (!same) rows = next;
  failed = down;
  listeners.forEach((fn) => fn());
};

/** A `status` frame's record replaces its row, or is appended when new. */
const patch = (list: readonly ManagerRow[], m: ManagerRow): ManagerRow[] =>
  list.some((x) => x.id === m.id) ? list.map((x) => (x.id === m.id ? { ...x, ...m } : x)) : [...list, m];

/** Starts the one fetch + visible-only poll for the first subscriber and stops them with the last; `status` frames patch rows and a waiting one refetches at once. The rows stay after the last one, so the next page shows them while it reads. */
export function subscribeManagerRows(socket: ManagersSocket, listener: () => void, deps: StoreDeps = {}): () => void {
  listeners.add(listener);
  readers++;
  if (!stop) {
    // A failed fetch (host down) says nothing about which managers there are: the rows stay, but none is shown at work.
    const load = (read: typeof readManagers = readManagers) => {
      const g = gen;
      return (deps.fetchRows ? deps.fetchRows() : read().then((d) => d.managers)).then((r) => g === gen && publish(r, false), () => g === gen && publish(rows && rows.map(calmRow), true));
    };
    void load();
    const stopPoll = startVisiblePoll(() => load(pollManagers), deps.pollMs ?? nextPollMs, deps.doc, deps.timers);
    const off = socket.on("status", (f) => {
      gen++;
      forgetManagers();
      if (rows) publish(patch(rows, f.manager as ManagerRow));
      if (f.status === "waiting" || f.status === "needs_you") void load();
    });
    const offConnection = socket.on("connection", (f: { up: boolean }) => { if (f.up) void load(); });
    // A chat archived or brought back elsewhere on the page changes here with that read. Only the mark is taken: a status frame may be newer than the rest.
    const offRead = onManagersRead((list) => {
      const closing = new Set(list.managers.filter((m) => m.closing).map((m) => m.id));
      if (rows) publish(rows.map(({ closing: _was, ...m }) => (closing.has(m.id) ? { ...m, closing: true as const } : m)));
    });
    stop = () => { stopPoll(); off(); offConnection(); offRead(); };
  }
  return () => {
    if (!listeners.delete(listener)) return;
    if (--readers === 0) { stop?.(); stop = null; gen++; }
  };
}

/** For tests: forgets the rows and the failed read, as before the first read. */
export function resetManagerRows(): void {
  rows = null;
  failed = false;
}

/** Before the first read after a reload, the list kept from the last visit. */
export const getManagerRows = (): StoreRows => rows ?? rememberedManagers()?.managers ?? null;

/** True when the last read of the list failed: the rows are the ones from before. */
export const managersFailed = (): boolean => failed;

/** `managersFailed`, for a component that also reads the rows: this starts no read of its own. */
export const useManagersFailed = (): boolean =>
  useSyncExternalStore((fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; }, managersFailed, managersFailed);

const managersUnread = (): boolean => rows === null || managersFailed();
/** True while no read on this visit says how the managers are now: still reading, or the last one failed. */
export const useManagersUnread = (): boolean =>
  useSyncExternalStore((fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; }, managersUnread, managersUnread);

/** The shared managers list; mounting it starts the single poll, the last unmount stops it. */
export function useManagerRows(): StoreRows {
  const socket = useManagersSocket();
  const sub = useCallback((fn: () => void) => subscribeManagerRows(socket, fn), [socket]);
  // A server render has no page before it: held rows only while somebody is reading them.
  return useSyncExternalStore(sub, getManagerRows, () => (stop ? getManagerRows() : null));
}
