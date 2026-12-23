import type { ManagersList } from "../../server/managers.types.ts";
import { listManagers } from "./managers.client.ts";
import { LIST_POLL_MS } from "./managers.live.ts";

// The managers list is polled by the app's shell (badges, tab) and by the Workspace's sidebar: one answer serves both.

/** An answer this fresh is as good as a new one for a poll. The next wait is cut by its age, so the polls fall into step and nobody's list gets older than LIST_POLL_MS. */
export const SHARE_MS = LIST_POLL_MS / 2;

let last: { at: number; list: Promise<ManagersList> } | null = null;

/** The list as it is now: always a request, which the next poll may use too. */
export function readManagers(read: () => Promise<ManagersList> = listManagers): Promise<ManagersList> {
  const mine = { at: Date.now(), list: read() };
  last = mine;
  mine.list.catch(() => { if (last === mine) last = null; }); // the caller hears of it; the next poll asks again
  return mine.list;
}

/** For a poll: the answer another part of the page got a moment ago (or waits for), else a request. */
export const pollManagers = (read?: () => Promise<ManagersList>): Promise<ManagersList> => (last && Date.now() - last.at < SHARE_MS ? last.list : readManagers(read));

/** How long a poll waits: until the last answer is LIST_POLL_MS old. */
export const nextPollMs = (): number => LIST_POLL_MS - (last ? Math.min(Date.now() - last.at, SHARE_MS) : 0);

/** A status frame is newer than the answer held: the next poll asks. */
export const forgetManagers = (): void => { last = null; };
