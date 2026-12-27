import { fallbackTitle } from "../../control/chat.title.fallback.ts";
import { titleText } from "../../control/message.mark.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ManagerRow } from "../../server/managers.types.ts";
import type { OutsideSession } from "../../managers/outside.sessions.ts";
import { useApi } from "./api.client.ts";
import { nextPollMs, onManagersRead, pollManagers, readManagers, rememberedManagers } from "./managers.list.shared.ts";
import { startVisiblePoll } from "./poll.visible.ts";
import { listHistory, type HistoryItem, type WorkspaceRoot } from "./workspace.client.ts";
import { rowTitle } from "./workspace.title.ts";

/** Width from which the rail sits beside the chat (below it, a drawer). */
export const WIDE_QUERY = "(min-width: 1024px)";

/** Where a failed read of the project list shows: as the page's error when there is nothing to show yet, else as a small note over the list already read. */
export const rootsFailure = (roots: readonly unknown[] | undefined, failure: Error | undefined): { error: Error | undefined; refreshError: Error | undefined } =>
  roots ? { error: undefined, refreshError: failure } : { error: failure, refreshError: undefined };

/** Known project folders: `undefined` while loading; `error` when the first read failed, `refreshError` when a later read did (the old list stays). */
export function useRoots(): { roots: WorkspaceRoot[] | undefined; error: Error | undefined; refreshError: Error | undefined; reload: () => void; /** The roots were read successfully since this load. */ fresh: boolean; /** The last read that settled failed, a retry under way included. */ readFailed: boolean } {
  const [tick, setTick] = useState(0);
  const [retried, setRetried] = useState<Error>(); // a failure a retry was asked for is no longer shown
  const state = useApi<{ roots: WorkspaceRoot[] }>("/api/workspace/roots", {}, tick);
  const { data, error } = state;
  const failed = useRef(error);
  failed.current = error;
  const reload = useCallback(() => { setRetried(failed.current); setTick((n) => n + 1); }, []);
  return { roots: data?.roots, fresh: !!data && !state.restored && !state.stale, readFailed: !!error, ...rootsFailure(data?.roots, error === retried ? undefined : error), reload };
}

const within = (cwd: string | null | undefined, root: string | undefined) => !root || (!!cwd && (cwd === root || cwd.startsWith(`${root}/`)));

/** A past chat in Recents: enough for `runContinue`; there is no process behind it, so a plain resume is always the option. */
export type PastChat = Pick<OutsideSession, "sessionId" | "title" | "cwd" | "lastTs" | "continueOptions"> & { agent: string; /** Reopened as a Workspace chat (short idle pause). */ workspace?: true };
export interface Recents {
  live: ManagerRow[]; past: PastChat[]; loaded: boolean; more: boolean; loadMore: () => void;
  /** Every live chat of every project (the projects sidebar's markers); absent in older callers' fixtures. */
  all?: ManagerRow[];
  /** Claude Code sessions running outside the host (the owner's terminal), every project; absent in older callers' fixtures. */
  terminal?: OutsideSession[];
  /** The live list was read since the mount; absent in older callers' fixtures. */
  fresh?: boolean;
}

/** A live chat's name everywhere (sidebar, chat header, tasks view, "Needs you"): the owner's, else the step it is on when its own title says nothing ("lanjut"), else the title the host keeps on the record (server/chat.title.ts), else "<folder> · <day>" until it has one. */
export const chatTitle = (m: Pick<ManagerRow, "name" | "title" | "cwd" | "createdAt"> & { board?: { step: string | null } }): string =>
  rowTitle(m, titleText(m.name ?? m.title ?? "").trim() || fallbackTitle(m.cwd, m.createdAt));

const asPast = (h: HistoryItem): PastChat => ({ sessionId: h.sessionId, title: h.title, cwd: null, lastTs: h.lastTs, agent: h.agent, continueOptions: ["resume", "fork"], workspace: true });

type HistoryPage = { items: HistoryItem[]; next: string | null };

/** Live chats and the project's full history (paged, newest first); live refreshes by a visibility-gated poll, history on `reload` and `loadMore`. */
export function useRecents(root: string | undefined): Recents & {
  reload: () => void; /** The live list was read since this mount: only then does a chat that is not in it not exist. */ fresh: boolean;
  /** Why the last read of the live list failed; the rows already held stay. */ failure: Error | undefined;
  /** `failure` once it is worth telling: the second in a row, or the first when no list was ever read. */ outage: Error | undefined;
} {
  const warm = rememberedManagers(); // what a page shows while it reads the list again
  const [all, setAll] = useState<ManagerRow[]>(warm?.managers ?? []);
  const [terminal, setTerminal] = useState<OutsideSession[]>(warm?.others ?? []);
  const [liveRead, setLiveRead] = useState(warm !== undefined);
  const [fresh, setFresh] = useState(false);
  const [miss, setMiss] = useState<{ error: Error; again: boolean }>();
  const failure = miss?.error;
  const outage = miss && (miss.again || !rememberedManagers()) ? miss.error : undefined;
  const [tick, setTick] = useState(0);
  const first = useApi<HistoryPage>(root ? "/api/workspace/history" : null, { root }, tick);
  const page = first.stale ? undefined : first.data; // never another project's chats
  // Later pages belong to the first page they were asked after.
  const [older, setOlder] = useState<HistoryPage & { after: HistoryPage }>();
  const later = older && older.after === page ? older : undefined;
  const next = later ? later.next : page?.next;
  const loadLive = useCallback((read: typeof readManagers = readManagers) => read().then(
    (r) => { setAll(r.managers); setTerminal(r.others ?? []); setFresh(true); setMiss(undefined); },
    (e: unknown) => { console.warn(`recents unavailable: ${(e as Error).message}`); setMiss((m) => ({ error: e as Error, again: !!m })); },
  ), [root]);
  useEffect(() => {
    void loadLive().then(() => setLiveRead(true));
    return startVisiblePoll(() => loadLive(pollManagers), nextPollMs);
  }, [loadLive]);
  useEffect(() => onManagersRead((list) => setAll(list.managers)), []); // read by another part of the page, as after /rename
  useEffect(() => { if (first.error) console.warn(`history unavailable: ${first.error.message}`); }, [first.error]);
  const settled = useRef(false); // once true it stays: a change of project does not put the page back to loading
  settled.current ||= liveRead && (!root || !!page || (!first.stale && !!first.error));
  const loadMore = () => {
    if (!root || !page || !next) return;
    void listHistory(root, next).then(
      (p) => setOlder((o) => ({ after: page, items: [...(o?.after === page ? o.items : []), ...p.items], next: p.next })),
      (e: unknown) => console.warn(`history unavailable: ${(e as Error).message}`),
    );
  };
  const open = all.filter((m) => !m.closing); // archived a moment ago: out of every list, but still held, so it is no past chat either
  const live = open.filter((m) => within(m.cwd, root));
  const held = new Set(all.flatMap((m) => [m.id, m.sessionId ?? m.id]));
  return {
    live, all: open, terminal, past: [...(page?.items ?? []), ...(later?.items ?? [])].filter((h) => !held.has(h.sessionId)).map(asPast), loaded: settled.current, fresh, failure, outage, more: !!next,
    loadMore, reload: () => { setOlder(undefined); setTick((n) => n + 1); void loadLive(); },
  };
}

/** True from 1024 px wide. */
export function useWide(): boolean {
  const [wide, setWide] = useState(() => typeof matchMedia === "function" && matchMedia(WIDE_QUERY).matches);
  useEffect(() => {
    const mq = matchMedia(WIDE_QUERY);
    const on = () => setWide(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return wide;
}
