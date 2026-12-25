import { useCallback, useSyncExternalStore } from "react";
import type { ManagerRow } from "../../server/managers.types.ts";
import { forgetManagers, nextPollMs, pollManagers, readManagers, rememberedManagers } from "./managers.list.shared.ts";
import type { ManagersSocket } from "./managers.socket.ts";
import { startVisiblePoll, type PollDoc, type PollTimers } from "./poll.visible.ts";
import { useManagersSocket } from "./use.managers.ts";

/** Host rows shared by the top-bar pill and the tab status; `null` until the first fetch, `[]` when the host is down. */
export type StoreRows = readonly ManagerRow[] | null;

/** Injection points for tests; the app uses the defaults. */
export interface StoreDeps { fetchRows?: () => Promise<readonly ManagerRow[]>; doc?: PollDoc; timers?: PollTimers; pollMs?: number }

let rows: StoreRows = null;
const listeners = new Set<() => void>();
let stop: (() => void) | null = null;
/** Bumped by every patch and by the last unsubscribe: a response that started before it is stale and dropped. */
let gen = 0;

/** Notifies only when the rows differ, so an unchanged poll leaves the tab icon alone. */
const publish = (next: StoreRows) => {
  if (rows && next && JSON.stringify(rows) === JSON.stringify(next)) return;
  rows = next;
  listeners.forEach((fn) => fn());
};

/** A `status` frame's record replaces its row, or is appended when new. */
const patch = (list: readonly ManagerRow[], m: ManagerRow): ManagerRow[] =>
  list.some((x) => x.id === m.id) ? list.map((x) => (x.id === m.id ? { ...x, ...m } : x)) : [...list, m];

/** Starts the one fetch + visible-only poll for the first subscriber and stops them with the last; `status` frames patch rows and a waiting one refetches at once. The rows stay after the last one, so the next page shows them while it reads. */
export function subscribeManagerRows(socket: ManagersSocket, listener: () => void, deps: StoreDeps = {}): () => void {
  listeners.add(listener);
  if (!stop) {
    // A failed fetch (host down) shows as no managers, as the presence pill did before.
    const load = (read: typeof readManagers = readManagers) => {
      const g = gen;
      return (deps.fetchRows ? deps.fetchRows() : read().then((d) => d.managers)).then((r) => g === gen && publish(r), () => g === gen && publish([]));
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
    stop = () => { stopPoll(); off(); offConnection(); };
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) { stop?.(); stop = null; gen++; }
  };
}

/** Before the first read after a reload, the list kept from the last visit. */
export const getManagerRows = (): StoreRows => rows ?? rememberedManagers()?.managers ?? null;

/** The shared managers list; mounting it starts the single poll, the last unmount stops it. */
export function useManagerRows(): StoreRows {
  const socket = useManagersSocket();
  const sub = useCallback((fn: () => void) => subscribeManagerRows(socket, fn), [socket]);
  // A server render has no page before it: held rows only while somebody is reading them.
  return useSyncExternalStore(sub, getManagerRows, () => (listeners.size ? getManagerRows() : null));
}
