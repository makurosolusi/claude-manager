import { useCallback, useEffect, useRef, useState } from "react";
import { SESSIONS } from "@/components/workspace.dock.browser.stop.tsx";
import { heldKey, hold, peek } from "@/lib/api.store.ts";
import { sessionsOf, withoutVideo, type BrowserSession } from "@/lib/browser.view.ts";
import { useHeld } from "@/lib/held.use.ts";
import { call } from "@/lib/managers.client.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { useBrowserFeed } from "@/lib/use.browser.feed.hooks.ts";
import { failOf, type ReadFail } from "@/lib/workspace.dock.read.ts";
import type { SeenView } from "../../server/browser.seen.hub.ts";

/** The list is read again this often while the tab is visible. */
export const BROWSER_POLL_MS = 5_000;
/** Where the list is held between pages; view.tab.allow.ts says what of it outlives a reload. */
export const BROWSERS = "card:browsers";
/** What GET /api/browser/sessions answers: the sessions we started and the browsers we only detected. */
export interface BrowserList { sessions: BrowserSession[]; seen: SeenView[] }
/** `seenError`: the last scan for detected browsers failed. */
interface HeldList extends BrowserList { seenError?: string | null }

/** Keeps a new list, or one half of it beside what is held of the other. */
const keep = (part: Partial<HeldList>): void => hold(BROWSERS, { sessions: [], seen: [], ...(peek(heldKey(BROWSERS))?.data as HeldList | undefined), ...part });

/**
 * The browser list: read now, then pushed over the dashboard socket (`bevent`: sessions, detected browsers, the scan's failure).
 * While the socket is down it is read every few seconds instead, only while the tab is visible. The last list is there on the first
 * draw; `restored`: it is from before a reload, so nothing is started from it. `fail` is the last read failure, `reload` tries again;
 * `on` false reads nothing.
 */
export function useBrowserList(on = true) {
  const held = useHeld<HeldList>(BROWSERS, on);
  const [fail, setFail] = useState<ReadFail | null>(null);
  const { feed, connected } = useBrowserFeed(undefined, on);
  const live = useRef(false);
  live.current = connected;
  /** What was pushed before the first read ended: one half says nothing about the other, so it waits for it. */
  const early = useRef<Partial<HeldList> | null>({});
  const take = useCallback((part: Partial<HeldList>) => {
    const all = { ...early.current, ...part };
    const known = peek(heldKey(BROWSERS));
    if (early.current && !(all.sessions && all.seen) && (!known || known.restored)) { early.current = all; return; }
    early.current = null;
    keep(all);
    if (all.sessions) setFail(null);
  }, []);
  const load = useCallback(async () => {
    try {
      const body = await call<Partial<BrowserList>>("GET", SESSIONS);
      take({ sessions: sessionsOf(body), seen: Array.isArray(body.seen) ? body.seen : [] });
    } catch (e) {
      const { current: waited } = early;
      early.current = null;
      if (waited?.sessions || waited?.seen) keep(waited);
      setFail(failOf(e));
    }
  }, [take]);
  useEffect(() => {
    if (!on) return;
    void load();
    return startVisiblePoll(() => (live.current ? undefined : load()), BROWSER_POLL_MS);
  }, [load, on]);
  useEffect(() => {
    if (!feed) return;
    const stops = [
      feed.on("sessions", (sessions) => take({ sessions: withoutVideo(sessions) })),
      feed.on("seen", (p) => take({ seen: p.seen, seenError: p.error })),
    ];
    return () => stops.forEach((s) => s());
  }, [feed, take]);
  const list: BrowserList | null = held.data ?? null;
  return { list, fail, okAt: held.okAt ?? null, restored: held.restored, seenError: held.data?.seenError ?? null, reload: load, feed, connected };
}
export type BrowserListState = ReturnType<typeof useBrowserList>;

export const openIn = (list: BrowserList | null): number => (list ? list.sessions.length + list.seen.length : 0);

/** Nothing is known yet: never read, or only a copy from before a reload that lists none. */
export const unread = ({ list, restored }: Pick<BrowserListState, "list" | "restored">): boolean => !list || (restored && openIn(list) === 0);
