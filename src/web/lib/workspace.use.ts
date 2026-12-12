import { unmarkMessage } from "../../control/message.mark.ts";
import { useCallback, useEffect, useState } from "react";
import type { ManagerRow } from "../../server/managers.types.ts";
import type { OutsideSession } from "../../managers/outside.sessions.ts";
import { listManagers } from "./managers.client.ts";
import { startVisiblePoll } from "./poll.visible.ts";
import { listHistory, listRoots, type HistoryItem, type WorkspaceRoot } from "./workspace.client.ts";

/** Recents refresh interval while the tab is visible, in ms. */
export const RECENTS_POLL_MS = 10_000;
/** Width from which the rail sits beside the chat (below it, a drawer). */
export const WIDE_QUERY = "(min-width: 1024px)";

/** Where a failed read of the project list shows: as the page's error when there is nothing to show yet, else as a small note over the list already read. */
export const rootsFailure = (roots: readonly unknown[] | undefined, failure: Error | undefined): { error: Error | undefined; refreshError: Error | undefined } =>
  roots ? { error: undefined, refreshError: failure } : { error: failure, refreshError: undefined };

/** Known project folders: `undefined` while loading; `error` when the first read failed, `refreshError` when a later read did (the old list stays). */
export function useRoots(): { roots: WorkspaceRoot[] | undefined; error: Error | undefined; refreshError: Error | undefined; reload: () => void } {
  const [roots, setRoots] = useState<WorkspaceRoot[]>();
  const [failure, setError] = useState<Error>();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    listRoots().then((r) => { if (alive) { setRoots(r); setError(undefined); } }, (e: unknown) => { if (alive) setError(e instanceof Error ? e : new Error(String(e))); });
    return () => { alive = false; };
  }, [tick]);
  return { roots, ...rootsFailure(roots, failure), reload: useCallback(() => { setError(undefined); setTick((n) => n + 1); }, []) };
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
  /** History titles by session id (Claude's title, else the first prompt): names a live chat that was never named. */
  titles?: Readonly<Record<string, string>>;
}

/** Placeholder of a chat with no name and no recorded first message yet. */
export const UNTITLED = "Untitled chat";
/** A live chat's name: its own, else its first message from history. */
export const chatTitle = (m: Pick<ManagerRow, "id" | "name" | "sessionId">, titles?: Readonly<Record<string, string>>): string =>
  unmarkMessage(m.name ?? titles?.[m.sessionId ?? m.id] ?? titles?.[m.id] ?? "").trim() || UNTITLED;

const asPast = (h: HistoryItem): PastChat => ({ sessionId: h.sessionId, title: h.title, cwd: null, lastTs: h.lastTs, agent: h.agent, continueOptions: ["resume", "fork"], workspace: true });

/** Live chats and the project's full history (paged, newest first); live refreshes by a visibility-gated poll, history on `reload` and `loadMore`. */
export function useRecents(root: string | undefined): Recents & { reload: () => void } {
  const [all, setAll] = useState<ManagerRow[]>([]);
  const [terminal, setTerminal] = useState<OutsideSession[]>([]);
  const [hist, setHist] = useState<{ items: HistoryItem[]; next: string | null }>({ items: [], next: null });
  const [loaded, setLoaded] = useState(false);
  const loadLive = useCallback(() => listManagers().then(
    (r) => { setAll(r.managers); setTerminal(r.others ?? []); },
    (e: unknown) => console.warn(`recents unavailable: ${(e as Error).message}`),
  ), [root]);
  const loadHistory = useCallback((before?: string) => (root ? listHistory(root, before) : Promise.resolve({ items: [], next: null })).then(
    (p) => setHist((h) => ({ items: before ? [...h.items, ...p.items] : p.items, next: p.next })),
    (e: unknown) => console.warn(`history unavailable: ${(e as Error).message}`),
  ), [root]);
  useEffect(() => {
    setHist({ items: [], next: null });
    void Promise.all([loadLive(), loadHistory()]).then(() => setLoaded(true));
    return startVisiblePoll(loadLive, RECENTS_POLL_MS);
  }, [loadLive, loadHistory]);
  const live = all.filter((m) => within(m.cwd, root));
  const held = new Set(live.flatMap((m) => [m.id, m.sessionId ?? m.id]));
  return {
    live, all, terminal, past: hist.items.filter((h) => !held.has(h.sessionId)).map(asPast), loaded, more: hist.next !== null,
    titles: Object.fromEntries(hist.items.map((h) => [h.sessionId, h.title])),
    loadMore: () => hist.next && void loadHistory(hist.next), reload: () => void Promise.all([loadLive(), loadHistory()]),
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
