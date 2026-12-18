import type { JobListResponse } from "../../server/jobs.types.ts";
import { useApi } from "./api.client.ts";
import { sessionsOf } from "./browser.view.ts";
import { JOBS_PATH } from "./jobs.client.ts";
import { useManagerRows } from "./managers.list.store.ts";
import { navLive, type NavLive } from "./nav.live.ts";
import { useNow } from "./now.ts";

const BROWSER_SESSIONS = "/api/browser/sessions";

/** Live counts for the sidebar: managers come from the shared list (socket-patched), browser sessions and jobs are read again when `tick` changes. */
export function useNavLive(tick: number): Record<string, NavLive> {
  const managers = useManagerRows() ?? [];
  const now = useNow();
  const browser = sessionsOf(useApi<unknown>(BROWSER_SESSIONS, {}, tick).data).length;
  const jobs = (useApi<JobListResponse>(JOBS_PATH, {}, tick).data?.items ?? []).filter((j) => j.status === "active").length;
  return navLive({ managers, now, browser, jobs });
}
