import { useCallback, useEffect, useState } from "react";
import { archiveSessions, unarchiveSessions } from "./sessions.archive.ts";
import { call, forget } from "./managers.client.ts";
import { plural } from "./format.ts";
import type { HistoryItem } from "./workspace.client.ts";

/** Most ids one archive call takes (the server caps a call at 500). */
const ARCHIVE_CHUNK = 500;
/** Most archived chats the Archived view lists. */
const ARCHIVED_LIMIT = 100;
export const NAMES_KEY = "cm-workspace-past-names";

/** A chat the user picked: an open one (has a process to stop) or a past one. `sessionId` is what gets archived. */
export interface ChatPick { id: string; live: boolean; sessionId: string | null }

/**
 * Deletes chats: an open chat is stopped first (the same call as its own Delete), then every session is archived, which hides it
 * and is reversible (the transcript stays on disk). Nothing is archived when stopping one fails, so nothing half-hides.
 */
export async function removeChats(picks: readonly ChatPick[]): Promise<void> {
  for (const p of picks.filter((x) => x.live)) {
    try { await forget(p.id); } catch (e) { throw new Error(`stopping chat ${p.id.slice(0, 8)} failed: ${e instanceof Error ? e.message : String(e)}`); }
  }
  const ids = picks.flatMap((p) => (p.sessionId ? [p.sessionId] : []));
  for (let i = 0; i < ids.length; i += ARCHIVE_CHUNK) await archiveSessions(ids.slice(i, i + ARCHIVE_CHUNK));
}

/** Brings archived chats back to Recents. */
export const restoreChats = (ids: readonly string[]): Promise<unknown> => unarchiveSessions(ids);

/** The project's chats archived by hand, newest first. */
export async function listArchived(root: string): Promise<HistoryItem[]> {
  const q = new URLSearchParams({ root, archived: "only", limit: String(ARCHIVED_LIMIT) });
  return (await call<{ items: HistoryItem[] }>("GET", `/api/workspace/history?${q}`)).items;
}

/** The Archived view's list; reads again when `active` turns on and on `reload`. `null` while loading. */
export function useArchived(root: string | undefined, active: boolean): { items: HistoryItem[] | null; error: string | null; reload: () => void } {
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!active || !root) return;
    let alive = true;
    listArchived(root).then((r) => { if (alive) { setItems(r); setError(null); } }, (e: unknown) => { if (alive) setError(e instanceof Error ? e.message : String(e)); });
    return () => { alive = false; };
  }, [root, active, tick]);
  return { items, error, reload: useCallback(() => setTick((n) => n + 1), []) };
}

type Names = Record<string, string>;
const readNames = (): Names => {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(NAMES_KEY) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Names) : {};
  } catch { return {}; }
};

/** Local names of past chats by session id (a past chat has no process to rename; the transcript is never edited). */
export function usePastNames(): { names: Readonly<Names>; setName: (sessionId: string, name: string) => void } {
  const [names, setNames] = useState<Names>(() => readNames());
  const setName = useCallback((sessionId: string, name: string) => setNames((cur) => {
    const next = { ...cur, [sessionId]: name };
    try { localStorage.setItem(NAMES_KEY, JSON.stringify(next)); } catch { /* private mode or quota: the name lasts until the page closes */ }
    return next;
  }), []);
  return { names, setName };
}

/** "Clear 12 chats from Older?" text for the confirm. */
export const clearTitle = (n: number, group: string): string => `Clear ${plural(n, "chat")} from ${group}?`;
