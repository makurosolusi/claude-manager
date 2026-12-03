import { useCallback, useEffect, useState } from "react";
import type { ChangeDiff, ChangeEntry, ChangesList, UndoResult } from "../../host/shadow.types.ts";
import { apiJson, whyFailed } from "./workspace.files.ts";
import { useManagersSocket } from "./use.managers.ts";

const BASE = "/api/workspace/changes";

/** Shown when Undo is unavailable for a save made while the host was off (manager decision 1). */
export const UNTRACKED_SAVE_NOTE = "Undo isn't available for this save because Claude's background service is off.";
/** Shown in place of the pill when a reply's changes were not recorded. */
export const UNTRACKED_REPLY_NOTE = "Changes weren't tracked for this reply";

const MINUS = "−";
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "3 files changed +12 −4"; null when nothing changed (the pill stays hidden). */
export function pillText(e: Pick<ChangeEntry, "files" | "added" | "removed">): string | null {
  if (e.files.length === 0) return null;
  return `${plural(e.files.length, "file", "files")} changed +${e.added} ${MINUS}${e.removed}`;
}

/** Entries grouped by reply: a turn's `turnId` (else its own id) is the group key; newest group first, order inside kept. */
export function groupByReply(entries: readonly ChangeEntry[]): { key: string; entries: ChangeEntry[] }[] {
  const groups = new Map<string, ChangeEntry[]>();
  for (const e of entries) groups.set(e.turnId ?? e.id, [...(groups.get(e.turnId ?? e.id) ?? []), e]);
  return [...groups].map(([key, list]) => ({ key, entries: list }));
}

/** Inserts or replaces `entry` by id and keeps the list newest first (a later `changes` event for the same id wins). */
export function upsertEntry(list: readonly ChangeEntry[], entry: ChangeEntry): ChangeEntry[] {
  return [entry, ...list.filter((e) => e.id !== entry.id)].sort((a, b) => b.at.localeCompare(a.at));
}

const q = (root: string, extra: Record<string, string | undefined> = {}) => {
  const p = new URLSearchParams({ root });
  for (const [k, v] of Object.entries(extra)) if (v) p.set(k, v);
  return p.toString();
};

export const listChanges = (root: string, before?: string) => apiJson<ChangesList>("GET", `${BASE}?${q(root, { before })}`);
export const getDiff = (root: string, entryId: string, path: string) => apiJson<ChangeDiff>("GET", `${BASE}/diff?${q(root, { entry: entryId, path })}`);
export const undoChange = (root: string, body: { entryId: string; path?: string; force?: boolean }) => apiJson<UndoResult>("POST", `${BASE}/undo?${q(root)}`, { json: body });

export interface ChangesState {
  /** `undefined` while loading. */
  list: ChangesList | undefined;
  /** Why the list could not be read (host off, offline), or null. */
  error: string | null;
  entries: ChangeEntry[];
  /** The entry of one reply (turn entries use the user message uuid as id). */
  byTurn: (userUuid: string) => ChangeEntry | undefined;
  loadMore: () => void;
  reload: () => void;
  upsert: (entry: ChangeEntry) => void;
}

/** A project's change history: the first page over REST, then `changes` socket events (an entry closing) upsert in place. */
export function useChanges(rootId: string | undefined, enabled = true): ChangesState {
  const socket = useManagersSocket();
  const [list, setList] = useState<ChangesList>();
  const [entries, setEntries] = useState<ChangeEntry[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => { setList(undefined); setEntries([]); setNext(null); setError(null); }, [rootId, enabled]);
  // `tick` (reload) refetches in place: the list stays on screen instead of flashing back to "loading".
  useEffect(() => {
    if (!rootId || !enabled) return;
    let alive = true;
    listChanges(rootId).then((r) => {
      if (!alive) return;
      setList(r);
      if (r.available) { setEntries(r.entries); setNext(r.next); }
    }, (e: unknown) => alive && setError(whyFailed(e)));
    return () => { alive = false; };
  }, [rootId, enabled, tick]);

  const upsert = useCallback((entry: ChangeEntry) => setEntries((l) => upsertEntry(l, entry)), []);
  useEffect(() => socket.on("ev", (f: { ev?: { type?: string; entry?: ChangeEntry } }) => { if (f.ev?.type === "changes" && f.ev.entry) upsert(f.ev.entry); }), [socket, upsert]);

  const loadMore = useCallback(() => {
    if (!rootId || !next) return;
    listChanges(rootId, next).then((r) => { if (r.available) { setEntries((l) => r.entries.reduce(upsertEntry, l)); setNext(r.next); } }, (e: unknown) => setError(whyFailed(e)));
  }, [rootId, next]);

  return { list: list && (list.available ? { ...list, entries, next } : list), error, entries, byTurn: (id) => entries.find((e) => e.id === id), loadMore, reload: () => setTick((n) => n + 1), upsert };
}

/** Shown when a create, rename, delete or upload cannot be undone for the same reason. */
export const UNTRACKED_OP_NOTE = "Undo isn't available for this change because Claude's background service is off.";
