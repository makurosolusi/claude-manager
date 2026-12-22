import { useEffect, useSyncExternalStore } from "react";
import { useApi } from "./api.client.ts";
import { sessionsOf } from "./browser.view.ts";
import { loadCounts }from "./inbox.conversations.ts";
import { useManagerRows } from "./managers.list.store.ts";
import { navLive, type NavLive } from "./nav.live.ts";
import { useNow } from "./now.ts";

const BROWSER_SESSIONS = "/api/browser/sessions";

let needs = 0;
let unread = 0;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
/** Sets the count every badge shows; the open Inbox calls it with what its list says, so the two never differ. */
export function publishNeeds(count: number): void {
  if (count === needs) return;
  needs = count;
  listeners.forEach((l) => l());
}

function publishUnread(count: number): void {
  if (count === unread) return;
  unread = count;
  listeners.forEach((l) => l());
}
/** Reads both counts now (a message arrived, a page was opened). A failed read (peers off, no session yet) counts none. */
export function refreshCounts(live: () => boolean = () => true): void {
  const set = (c: { needs: number; unread: number }) => { if (live()) { publishNeeds(c.needs); publishUnread(c.unread); } };
  loadCounts().then(set, () => set({ needs: 0, unread: 0 }));
}
/** How many messages are unread, as of the last read of the counts. */
export const useUnreadMessages = (): number => useSyncExternalStore(subscribe, () => unread, () => 0);

/**
 * How many conversations need the owner: read again when `tick` changes and on the shared 30-second clock (an arrival does
 * not move the sync tick).
 */
export function useWaitingMessages(tick = 0): number {
  const now = useNow();
  useEffect(() => {
    let live = true;
    refreshCounts(() => live);
    return () => { live = false; };
  }, [tick, now]);
  return useSyncExternalStore(subscribe, () => needs, () => 0);
}

/** Live counts for the sidebar: managers come from the shared list (socket-patched), browser sessions and what needs the owner are read again when `tick` changes. */
export function useNavLive(tick: number): Record<string, NavLive> {
  const managers = useManagerRows() ?? [];
  const now = useNow();
  const browser = sessionsOf(useApi<unknown>(BROWSER_SESSIONS, {}, tick).data).length;
  const messages = useWaitingMessages(tick);
  return navLive({ managers, now, browser, messages });
}
