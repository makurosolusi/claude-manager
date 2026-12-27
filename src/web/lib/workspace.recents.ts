import { useCallback, useEffect, useState } from "react";
import { words } from "../../lang/lang.ts";
import { unarchiveSessions } from "./sessions.archive.ts";
import { call } from "./managers.client.ts";
import type { HistoryItem } from "./workspace.client.ts";
import { apiJson } from "./workspace.files.ts";
import { chatName } from "./plain.names.ts";
import { useHeld } from "./held.use.ts";
import { heldName } from "./workspace.dock.read.ts";

/** Most ids one archive call takes (the server caps a call at 500). */
const ARCHIVE_CHUNK = 500;
/** Most archived chats the Archived view lists. */
const ARCHIVED_LIMIT = 100;
export const NAMES_KEY = "cm-workspace-past-names";

/**
 * A chat the user picked: an open one (has a process to stop) or a past one. `sessionId` is what gets archived or deleted:
 * for an open chat its record id, or the session that `/clear` started; `title` names it in messages.
 */
export interface ChatPick { id: string; live: boolean; sessionId: string; title?: string; /** It works or waits for the owner: archiving ends that. */ busy?: boolean; /** The name the owner gave an open chat: the host drops it when the chat closes. */ name?: string }

const SAY = words(
  { stopFailed: (why: string) => `stopping a chat failed: ${why}`, changeFailed: (why: string) => `the change failed: ${why}` },
  { stopFailed: (why) => `gagal menghentikan chat: ${why}`, changeFailed: (why) => `perubahan gagal: ${why}` },
);
export const nameOf = (p: Pick<ChatPick, "id" | "title">) => (p.title ? `"${p.title}"` : chatName(null));
const whyText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A failed stop-then-act: `stage` says which step failed, `stopped` names the chats already stopped by then. The page words it, never the raw API text. */
export class ChatActionError extends Error {
  constructor(readonly stage: "stop" | "act", readonly stopped: readonly string[], cause: unknown) {
    super(SAY("en")[stage === "stop" ? "stopFailed" : "changeFailed"](whyText(cause)), { cause }); // for logs: English
  }
}

/**
 * Stops the open chats of `picks` (the same call as their own Delete), then runs `then` on every session id. Nothing runs when
 * stopping one fails, so nothing half-changes; the error (ChatActionError) names the chats already stopped by then.
 */
export async function stopThen<T>(picks: readonly ChatPick[], forgetOne: (id: string) => Promise<unknown>, then: (sessionIds: string[]) => Promise<T>): Promise<T> {
  const stopped: string[] = [];
  for (const p of picks.filter((x) => x.live)) {
    try { await forgetOne(p.id); } catch (e) { throw new ChatActionError("stop", stopped, e); }
    stopped.push(nameOf(p));
  }
  try {
    return await then(picks.map((p) => p.sessionId));
  } catch (e) {
    throw new ChatActionError("act", stopped, e);
  }
}

/** Runs `run` on `all`, one server call's worth at a time. */
const inChunks = async <T,>(all: readonly T[], run: (some: T[]) => Promise<unknown>): Promise<void> => { for (let i = 0; i < all.length; i += ARCHIVE_CHUNK) await run(all.slice(i, i + ARCHIVE_CHUNK)); };

/** Archives chats: they are only marked, and the server closes the open ones once the Undo time is over (workspace.chats.closing.ts). */
export const removeChats = (picks: readonly ChatPick[]): Promise<void> => inChunks(picks, (some) =>
  apiJson("POST", "/api/workspace/chats/archive", { json: { ids: some.map((p) => p.sessionId), open: some.filter((p) => p.live).map(({ id, sessionId }) => ({ id, sessionId })) } }));

/** Brings archived chats back to Recents; one that is still open stays open, exactly as it was. */
export const restoreChats = (ids: readonly string[]): Promise<void> => inChunks(ids, unarchiveSessions);

/** One page of the project's chats archived by hand, newest first; `before` is the previous page's `next`. */
export async function listArchived(root: string, before?: string): Promise<{ items: HistoryItem[]; next: string | null }> {
  const q = new URLSearchParams({ root, archived: "only", limit: String(ARCHIVED_LIMIT), ...(before ? { before } : {}) });
  return call<{ items: HistoryItem[]; next: string | null }>("GET", `/api/workspace/history?${q}`);
}

/** The Archived view's list, paged ARCHIVED_LIMIT at a time; reads again when `active` turns on and on `reload`. `null` while loading. */
export function useArchived(root: string | undefined, active: boolean): { items: HistoryItem[] | null; error: string | null; more: boolean; loadMore: () => void; reload: () => void } {
  const at = heldName("card:archived", root ?? "");
  const { data: page, hold: setPage } = useHeld<{ items: HistoryItem[]; next: string | null }>(root ? at : null, active);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!active || !root) return;
    let alive = true;
    listArchived(root).then((r) => { if (alive) { setPage(r); setError(null); } }, (e: unknown) => { if (alive) setError(whyText(e)); });
    return () => { alive = false; };
  }, [root, active, tick, setPage]);
  const loadMore = useCallback(() => {
    if (!root || !page?.next) return;
    listArchived(root, page.next).then((r) => setPage({ items: [...page.items, ...r.items], next: r.next }), (e: unknown) => setError(whyText(e)));
  }, [root, page, setPage]);
  return { items: page?.items ?? null, error, more: !!page?.next, loadMore, reload: useCallback(() => setTick((n) => n + 1), []) };
}

type Names = Record<string, string>;
/** The stored local names, keeping only string values (anything else in storage is dropped). */
export function readNames(store?: Pick<Storage, "getItem">): Names {
  try {
    const v: unknown = JSON.parse((store ?? localStorage).getItem(NAMES_KEY) ?? "{}");
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch { return {}; } // no, unreadable or corrupt storage: no local names
}

/** Stores one local name over what storage holds now (another tab may have written since this one read). */
export function writeName(sessionId: string, name: string, store?: Pick<Storage, "getItem" | "setItem">): Names {
  const next = { ...readNames(store), [sessionId]: name };
  try { (store ?? localStorage).setItem(NAMES_KEY, JSON.stringify(next)); } catch { /* private mode or quota: the name lasts until the page closes */ }
  return next;
}

const NAMES_EVENT = "cm:past-names";
/** Keeps the names the owner gave the open chats of `picks`, so a chat restored from Archived later still has its name in this browser. */
export function keepNames(picks: readonly ChatPick[], store?: Pick<Storage, "getItem" | "setItem">): void {
  const named = picks.filter((p) => p.live && p.name);
  for (const p of named) writeName(p.sessionId, p.name!, store);
  if (named.length && typeof window !== "undefined") dispatchEvent(new Event(NAMES_EVENT));
}

/** Local names of past chats by session id (a past chat has no process to rename; the transcript is never edited). */
export function usePastNames(): { names: Readonly<Names>; setName: (sessionId: string, name: string) => void } {
  const [names, setNames] = useState<Names>(() => readNames());
  useEffect(() => { // written by an archive, here or from the header
    const on = () => setNames(readNames());
    addEventListener(NAMES_EVENT, on);
    return () => removeEventListener(NAMES_EVENT, on);
  }, []);
  const setName = useCallback((sessionId: string, name: string) => setNames((cur) => ({ ...cur, ...writeName(sessionId, name) })), []);
  return { names, setName };
}

