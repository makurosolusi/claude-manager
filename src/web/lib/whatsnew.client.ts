import { useEffect, useSyncExternalStore } from "react";
import { buildKey, type WhatsnewView } from "../../whatsnew/whatsnew.types.ts";
import { getJson } from "./api.client.ts";
import { sendJson } from "./api.write.ts";

// The "What's new" view of this dashboard's own build, shared by the sidebar entry, the update toast and the page, so
// Mark all as seen clears the dot everywhere at once. A remote's dashboard reads its own /api/whatsnew.

export const WHATSNEW_API = "/api/whatsnew";
export const WHATSNEW_SEEN_API = "/api/whatsnew/seen";
export const WHATSNEW_MEDIA = "/api/whatsnew/media/";
/** The page's route. */
export const WHATSNEW_PATH = "/whatsnew";
/** Releases per page (the server keeps Unreleased and the newest release on the first). */
export const WHATSNEW_PAGE = 10;
/** The seen route is not etag-guarded. */
const NO_ETAG = "";

/** The calls the store makes; tests pass fakes. */
export const WHATSNEW_IO = {
  get: (offset: number): Promise<WhatsnewView> => getJson<WhatsnewView>(WHATSNEW_API, { offset, limit: WHATSNEW_PAGE }),
  put: (body: { all: true } | { toastFor: string }): Promise<WhatsnewView> => sendJson<WhatsnewView>("PUT", WHATSNEW_SEEN_API, body, NO_ETAG),
};

export interface WhatsnewState { view?: WhatsnewView; error?: Error }
let state: WhatsnewState = {};
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();
const set = (next: WhatsnewState) => { state = next; for (const fn of listeners) fn(); };
const subscribe = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn));
const EMPTY: WhatsnewState = {};

/** Current state, for tests and non-React callers. */
export const whatsnewState = (): WhatsnewState => state;
/** Test hook: forgets the loaded view. */
export const resetWhatsnew = (): void => { inflight = null; set({}); };

/** Loads the first page once (later callers share the request); `force` reads it again. */
export function loadWhatsnew(force = false): Promise<void> {
  if (inflight && !force) return inflight;
  if (state.view && !force) return Promise.resolve();
  inflight = WHATSNEW_IO.get(0).then(
    (view) => set({ view }),
    (err: unknown) => {
      console.warn(`whatsnew: GET ${WHATSNEW_API} failed: ${(err as Error).message}`);
      set({ ...state, error: err as Error });
    },
  ).finally(() => { inflight = null; });
  return inflight;
}

/** The shared view, loaded on first use; undefined while loading. */
export function useWhatsnew(): WhatsnewState {
  useEffect(() => { void loadWhatsnew(); }, []);
  return useSyncExternalStore(subscribe, () => state, () => EMPTY);
}

/** An older page of releases (the page's Show older). */
export const loadOlder = (offset: number): Promise<WhatsnewView> => WHATSNEW_IO.get(offset);

/** Mark all as seen (the only thing that clears the unread dot); the new view replaces the shared one. Throws with the server's reason. */
export async function markAllSeen(): Promise<void> {
  set({ view: await WHATSNEW_IO.put({ all: true }) });
}

/** Remembers that the update toast showed for this build, so it shows once per build; items stay unread. */
export async function markToast(key: string): Promise<void> {
  set({ view: await WHATSNEW_IO.put({ toastFor: key }) });
}

/** The update toast is due when something is unread and it has not shown for this build yet. */
export const toastDue = (view: WhatsnewView | undefined): boolean =>
  !!view && view.unread > 0 && view.seen.toastFor !== buildKey(view);

/** The toast line: "Updated to 3.22.0 · 4 changes". */
export const toastText = (view: Pick<WhatsnewView, "version" | "unread">): string =>
  `Updated to ${view.version} · ${view.unread} ${view.unread === 1 ? "change" : "changes"}`;
