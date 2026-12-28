import { useEffect, useSyncExternalStore } from "react";
import { useApi } from "./api.client.ts";
import { read } from "./api.store.ts";
import { sessionsOf } from "./browser.view.ts";
import { loadCounts }from "./inbox.conversations.ts";
import { useManagerRows } from "./managers.list.store.ts";
import { navLive, type NavLive } from "./nav.live.ts";
import { useNow } from "./now.ts";
import { startVisiblePoll } from "./poll.visible.ts";
import { isRunning } from "./presence.menu.ts";

const BROWSER_SESSIONS = "/api/browser/sessions";
const DESKTOP_USING = "/api/desktop/using";
/** How often it is asked whether an agent uses the Mac, while one could. */
const USING_MS = 5_000;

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

let watchers = 0;
let stopUsing: (() => void) | undefined;
/** One timer however many menus are drawn (sidebar and phone drawer); returns what leaves it. */
function watchUsing(): () => void {
  if (watchers++ === 0) stopUsing = startVisiblePoll(() => read(DESKTOP_USING, { force: false }), USING_MS);
  return () => { if (--watchers === 0) stopUsing?.(); };
}

/**
 * Whether an agent is using the Mac. Read again when `tick` changes and on the shared 30-second clock, and every 5 s while
 * a manager is running or one was using it. A read that failed counts as no.
 */
function useDesktopWorking(tick: number, running: boolean): boolean {
  const now = useNow();
  const { data, error } = useApi<{ working?: unknown } | null>(DESKTOP_USING);
  const working = !error && data?.working === true;
  useEffect(() => read(DESKTOP_USING, { force: true }), [tick, now]);
  const watch = running || working;
  useEffect(() => (watch ? watchUsing() : undefined), [watch]);
  return working;
}

/** Live counts for the sidebar: managers come from the shared list (socket-patched), browser sessions and what needs the owner are read again when `tick` changes. */
export function useNavLive(tick: number): Record<string, NavLive> {
  const managers = useManagerRows() ?? [];
  const now = useNow();
  const browser = sessionsOf(useApi<unknown>(BROWSER_SESSIONS, {}, tick).data).length;
  const messages = useWaitingMessages(tick);
  const desktop = useDesktopWorking(tick, managers.some((m) => isRunning(m, now)));
  return navLive({ managers, now, browser, messages, desktop });
}
