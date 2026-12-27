import type { ManagersList } from "../../server/managers.types.ts";
import { awaitRead, type Entry } from "./api.store.ts";
import { listManagers } from "./managers.client.ts";

// The managers list is polled by the app's shell (badges, tab) and by the Workspace's sidebar: one answer serves both.

/** Fallback refresh of the list (other sessions have no socket frames). */
export const LIST_POLL_MS = 10_000;

/** An answer this fresh is as good as a new one for a poll. The next wait is cut by its age, so the polls fall into step and nobody's list gets older than LIST_POLL_MS. */
export const SHARE_MS = LIST_POLL_MS / 2;

let last: { at: number; list: Promise<ManagersList> } | null = null;

let remembered: ManagersList | undefined;
let firstRead: (() => void) | undefined;

let sent = 0;
let applied = 0;

/** Takes the list kept from an earlier visit out of `entries`: it is drawn until a read, and is never an answer to a poll. */
export function seedManagers(entries: Entry[]): Entry[] {
  remembered = entries.find((e) => e.path === "/api/managers")?.data as ManagersList | undefined;
  firstRead?.();
  firstRead = remembered && awaitRead(); // the app's shell reads the list on every page
  return entries.filter((e) => e.path !== "/api/managers");
}

/** The newest list read; before the first one after a reload, the list kept from the last visit. */
export const rememberedManagers = (): ManagersList | undefined => remembered;

/** A list a page read on its own and shows: a return starts with it. */
export const keepManagers = (list: ManagersList): void => { remembered = list; };

const hearers = new Set<(list: ManagersList) => void>();
/** Hears every newer list some part of the page read, so what it shows changes with that part; asks nothing itself. */
export function onManagersRead(hear: (list: ManagersList) => void): () => void {
  hearers.add(hear);
  return () => { hearers.delete(hear); };
}

/** The list as it is now: always a request, which the next poll may use too. */
export function readManagers(read: () => Promise<ManagersList> = listManagers): Promise<ManagersList> {
  const seq = ++sent;
  // Answers can overtake each other: one that arrives after a newer read's answers with that newer list.
  const list = read().then((got) => {
    if (!Array.isArray(got?.managers)) throw new Error("reading the managers list: the reply has no managers list");
    if (seq > applied) { applied = seq; remembered = got; for (const hear of hearers) hear(got); }
    return remembered!;
  });
  const mine = { at: Date.now(), list };
  last = mine;
  mine.list.then(() => firstRead?.(), () => { firstRead?.(); if (last === mine) last = null; }); // the caller hears of a failure; the next poll asks again
  return mine.list;
}

/** For a poll: the answer another part of the page got a moment ago (or waits for), else a request. */
export const pollManagers = (read?: () => Promise<ManagersList>): Promise<ManagersList> => (last && Date.now() - last.at < SHARE_MS ? last.list : readManagers(read));

/** How long a poll waits: until the last answer is LIST_POLL_MS old. */
export const nextPollMs = (): number => LIST_POLL_MS - (last ? Math.min(Date.now() - last.at, SHARE_MS) : 0);

/** A status frame is newer than the answer held: the next poll asks. */
export const forgetManagers = (): void => { last = null; };
