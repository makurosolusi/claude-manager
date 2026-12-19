import type { JobListResponse } from "../../server/jobs.types.ts";
import { useApi } from "./api.client.ts";
import { sessionsOf } from "./browser.view.ts";
import { JOBS_PATH } from "./jobs.client.ts";
import { useManagerRows } from "./managers.list.store.ts";
import { navLive, type NavLive } from "./nav.live.ts";
import { useNow } from "./now.ts";
import { PEERS_PATH } from "./peers.client.ts";

const BROWSER_SESSIONS = "/api/browser/sessions";
const WAITING_REVIEW = `${PEERS_PATH}/review`;

/**
 * How many friends' messages wait for review: read again when `tick` changes and on the shared 30-second clock (an arrival does
 * not move the sync tick). A failed read (peers off, no session yet) counts none.
 */
export function useWaitingMessages(tick = 0): number {
  const now = useNow();
  const { data } = useApi<{ items?: unknown[] }>(WAITING_REVIEW, { state: "waiting" }, tick + now);
  return Array.isArray(data?.items) ? data.items.length : 0;
}

/** Live counts for the sidebar: managers come from the shared list (socket-patched), browser sessions, jobs and waiting messages are read again when `tick` changes. */
export function useNavLive(tick: number): Record<string, NavLive> {
  const managers = useManagerRows() ?? [];
  const now = useNow();
  const browser = sessionsOf(useApi<unknown>(BROWSER_SESSIONS, {}, tick).data).length;
  const jobs = (useApi<JobListResponse>(JOBS_PATH, {}, tick).data?.items ?? []).filter((j) => j.status === "active").length;
  const messages = useWaitingMessages(tick);
  return navLive({ managers, now, browser, jobs, messages });
}
