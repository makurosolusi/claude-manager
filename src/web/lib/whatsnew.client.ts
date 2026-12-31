import { useEffect, useSyncExternalStore } from "react";
import { words } from "../../lang/lang.ts";
import type { WhatsnewView } from "../../whatsnew/whatsnew.types.ts";
import { getJson } from "./api.client.ts";
import { sendJson } from "./api.write.ts";
import { fnv1a32 } from "./color.tokens.ts";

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

/** The largest page the server sends; a search reads the remaining releases in pages this big. */
export const WHATSNEW_MAX_PAGE = 50;

/** The calls the store makes; tests pass fakes. */
export const WHATSNEW_IO = {
  get: (offset: number, limit = WHATSNEW_PAGE): Promise<WhatsnewView> => getJson<WhatsnewView>(WHATSNEW_API, { offset, limit }),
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
export const resetWhatsnew = (): void => { inflight = null; seenVersion = undefined; set({}); };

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

/** The last `dataVersion` the store loaded for; many callers with the same version cause one read. */
let seenVersion: number | undefined;

/** Loads on first use, and again when the shell's `dataVersion` moves (new data on the server, e.g. a reinstall). */
export function refreshOn(dataVersion: number | undefined): Promise<void> {
  if (dataVersion === undefined || dataVersion === seenVersion) return loadWhatsnew();
  const moved = seenVersion !== undefined;
  seenVersion = dataVersion;
  return loadWhatsnew(moved);
}

/** The shared view, loaded on first use and re-read when `dataVersion` changes; undefined while loading. */
export function useWhatsnew(dataVersion?: number): WhatsnewState {
  useEffect(() => { void refreshOn(dataVersion); }, [dataVersion]);
  return useSyncExternalStore(subscribe, () => state, () => EMPTY);
}

/** An older page of releases (the page's Show older). */
export const loadOlder = (offset: number): Promise<WhatsnewView> => WHATSNEW_IO.get(offset);

/** Every release from `offset` to `total`, in the largest pages, so a search covers the whole build and not only the pages shown. */
export async function loadRest(offset: number, total: number): Promise<WhatsnewView["releases"]> {
  const out: WhatsnewView["releases"] = [];
  for (let at = offset; at < total;) {
    const page = (await WHATSNEW_IO.get(at, WHATSNEW_MAX_PAGE)).releases;
    if (page.length === 0) break; // the build has fewer releases than `total` said; stop instead of looping
    out.push(...page);
    at += page.length;
  }
  return out;
}

/** Mark all as seen (clears the unread dot); the new view replaces the shared one. Throws with the server's reason. */
export async function markAllSeen(): Promise<void> {
  set({ view: await WHATSNEW_IO.put({ all: true }) });
}

/** What was seen when the page opened: the header count and the New marks keep reading it after the notes are marked. */
export type Visit = Pick<WhatsnewView, "seen" | "unread">;

/** True when opening the page has something to record: unread changes, or the first visit. */
export const needsMark = (v: Visit): boolean => v.unread > 0 || !v.seen.marked;

/** Opening the page counts as having seen it. A dashboard that may not write only logs: the page reads as before. */
export async function markOnOpen(visit: Visit): Promise<void> {
  if (!needsMark(visit)) return;
  try {
    await markAllSeen();
  } catch (err) {
    console.warn(`whatsnew: marking as seen on open failed: ${(err as Error).message}`);
  }
}

/** Remembers that the update toast showed for this build, so it shows once per build; items stay unread. */
export async function markToast(key: string): Promise<void> {
  set({ view: await WHATSNEW_IO.put({ toastFor: key }) });
}

/**
 * The key the toast remembers: the version plus a hash of the first page's release versions and item ids. It stays the
 * same across restarts of a source run (whose `builtAt` is the start time) and changes when the notes change, so the toast
 * shows once per build in dev and in released builds alike.
 */
export function toastKey(view: Pick<WhatsnewView, "version" | "releases">): string {
  const ids = view.releases.map((r) => `${r.version ?? "unreleased"}:${r.items.map((i) => i.id).join(",")}`).join(";");
  return `${view.version}+${fnv1a32(ids).toString(36)}`;
}

/** A brand-new install: nothing was ever seen or shown, so nothing was updated (whatsnew.seen.store.ts `defaultSeen`). */
export const firstStart = ({ seen }: Pick<WhatsnewView, "seen">): boolean => seen.toastFor === null && !seen.marked;

/** The update toast is due when something is unread and it has not shown for these notes yet. */
export const toastDue = (view: WhatsnewView | undefined): boolean =>
  !!view && view.unread > 0 && view.seen.toastFor !== toastKey(view);

const SAY = words(
  { toast: (version: string, n: number) => `Updated to ${version} · ${n} ${n === 1 ? "change" : "changes"}` },
  { toast: (version, n) => `Diperbarui ke ${version} · ${n} perubahan` },
);

/** The toast line: "Updated to 3.22.0 · 4 changes". */
export const toastText = (view: Pick<WhatsnewView, "version" | "unread">): string => SAY().toast(view.version, view.unread);
