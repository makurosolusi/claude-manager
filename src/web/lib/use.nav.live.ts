import { useEffect, useState } from "react";
import { useApi } from "./api.client.ts";
import { sessionsOf } from "./browser.view.ts";
import { useManagerRows } from "./managers.list.store.ts";
import { getFeedback } from "./feedback.client.ts";
import { navLive, type NavLive } from "./nav.live.ts";
import { useNow } from "./now.ts";
import { PEERS_PATH } from "./peers.client.ts";
import { getJsonWithToken } from "./workspace.files.ts";

const BROWSER_SESSIONS = "/api/browser/sessions";
const WAITING_REVIEW = `${PEERS_PATH}/review`;

/**
 * How many friends' messages wait for review: read again when `tick` changes and on the shared 30-second clock (an arrival does
 * not move the sync tick). A failed read (peers off, no session yet) counts none.
 */
export function useWaitingMessages(tick = 0): number {
  const now = useNow();
  const [count, setCount] = useState(0);
  useEffect(() => {
    let live = true;
    // The review route checks the page token (peers.api.ts checkRead): a plain `useApi` GET is refused with 403.
    getJsonWithToken<{ items?: unknown[] }>(WAITING_REVIEW, { state: "waiting" }).then(
      (r) => { if (live) setCount(Array.isArray(r.items) ? r.items.length : 0); },
      () => { if (live) setCount(0); },
    );
    return () => { live = false; };
  }, [tick, now]);
  return count;
}

/** New feedback reports from the local view (no call to the feedback server), read again when `tick` or the shared clock changes. A failed read counts none. */
export function useFeedbackNew(tick = 0): number {
  const now = useNow();
  const [count, setCount] = useState(0);
  useEffect(() => {
    const ctrl = new AbortController();
    getFeedback(ctrl.signal).then((v) => setCount(v.newCount ?? 0), () => { if (!ctrl.signal.aborted) setCount(0); });
    return () => ctrl.abort();
  }, [tick, now]);
  return count;
}

/** Live counts for the sidebar: managers come from the shared list (socket-patched), browser sessions and waiting messages are read again when `tick` changes. */
export function useNavLive(tick: number): Record<string, NavLive> {
  const managers = useManagerRows() ?? [];
  const now = useNow();
  const browser = sessionsOf(useApi<unknown>(BROWSER_SESSIONS, {}, tick).data).length;
  const messages = useWaitingMessages(tick);
  const feedback = useFeedbackNew(tick);
  return navLive({ managers, now, browser, messages, feedback });
}
