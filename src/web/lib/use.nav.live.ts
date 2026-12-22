import { useEffect, useSyncExternalStore } from "react";
import { useApi } from "./api.client.ts";
import { sessionsOf } from "./browser.view.ts";
import { loadNeeds } from "./inbox.conversations.ts";
import { useManagerRows } from "./managers.list.store.ts";
import { navLive, type NavLive } from "./nav.live.ts";
import { useNow } from "./now.ts";

const BROWSER_SESSIONS = "/api/browser/sessions";

let needs = 0;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
/** Sets the count every badge shows; the open Inbox calls it with what its list says, so the two never differ. */
export function publishNeeds(count: number): void {
  if (count === needs) return;
  needs = count;
  listeners.forEach((l) => l());
}

/**
 * How many conversations need the owner: read again when `tick` changes and on the shared 30-second clock (an arrival does
 * not move the sync tick). A failed read (peers off, no session yet) counts none.
 */
export function useWaitingMessages(tick = 0): number {
  const now = useNow();
  useEffect(() => {
    let live = true;
    loadNeeds().then((n) => { if (live) publishNeeds(n); }, () => { if (live) publishNeeds(0); });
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
