import { useCallback, useEffect, useState } from "react";
import type { ChangeDiff, ChangedFile, ChangeEntry, ChangesList, ReplyTotal, UndoResult } from "../../host/shadow.types.ts";
import { words } from "../../lang/lang.ts";
import { useKeyEffect } from "./key.effect.use.ts";
import { heldKey, hold, peek } from "./api.store.ts";
import { useHeld } from "./held.use.ts";
import { heldName } from "./workspace.dock.read.ts";
import { fmtInt } from "./format.ts";
import { apiJson, whyFailed } from "./workspace.files.ts";
import type { ManagersSocket } from "./managers.socket.ts";
import { useManagersSocket } from "./use.managers.ts";

const BASE = "/api/workspace/changes";

const MINUS = "−";
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const SAY = words(
  {
    untrackedSave: "Undo isn't available for this save because Claude's background service is off.",
    untrackedReply: "Changes weren't tracked for this reply",
    partlyTracked: "Some changes weren't tracked",
    untrackedOp: "Undo isn't available for this change because Claude's background service is off.",
    pill: (files: number, added: number, removed: number) => `${plural(files, "file", "files")} changed +${added} ${MINUS}${removed}`,
    /** What an Undo restores and, as far as known, what it leaves. */
    reach: (files: number, merges: number, commits: number, messages: number) => {
      const left = [merges && plural(merges, "merge", "merges"), commits && plural(commits, "commit", "commits")].filter(Boolean);
      return [
        `Restores ${plural(files, "file", "files")}.`,
        left.length ? `Does not take back ${left.join(", ")}.` : "",
        messages ? `Does not unsend ${plural(messages, "message", "messages")}.` : "",
      ].filter(Boolean).join(" ");
    },
  },
  {
    untrackedSave: "Simpanan ini tidak bisa dibatalkan karena layanan latar belakang Claude sedang mati.",
    untrackedReply: "Perubahan dari balasan ini tidak tercatat",
    partlyTracked: "Sebagian perubahan tidak tercatat",
    untrackedOp: "Perubahan ini tidak bisa dibatalkan karena layanan latar belakang Claude sedang mati.",
    pill: (files, added, removed) => `${fmtInt(files)} file berubah +${fmtInt(added)} ${MINUS}${fmtInt(removed)}`,
    reach: (files, merges, commits, messages) => {
      const left = [merges && `${fmtInt(merges)} merge`, commits && `${fmtInt(commits)} commit`].filter(Boolean);
      return [
        `Memulihkan ${fmtInt(files)} file.`,
        left.length ? `Tidak menarik kembali ${left.join(", ")}.` : "",
        messages ? `Pesan yang sudah terkirim (${fmtInt(messages)}) tetap terkirim.` : "",
      ].filter(Boolean).join(" ");
    },
  },
);

/** The English text; on screen use the functions below. */
export const UNTRACKED_SAVE_NOTE = SAY("en").untrackedSave;
export const UNTRACKED_REPLY_NOTE = SAY("en").untrackedReply;
/** Shown when Undo is unavailable for a save made while the host was off (manager decision 1). */
export const untrackedSaveNote = () => SAY().untrackedSave;
/** Shown in place of the pill when a reply's changes were not recorded. */
export const untrackedReplyNote = () => SAY().untrackedReply;
/** Beside the pill when only a part of a reply was recorded. */
export const partlyTrackedNote = () => SAY().partlyTracked;
/** Shown when a create, rename, delete or upload cannot be undone for the same reason as a save. */
export const untrackedOpNote = () => SAY().untrackedOp;

/** "3 files changed +12 −4"; null when nothing changed (the pill stays hidden). */
export function pillText(e: Pick<ChangeEntry, "files" | "added" | "removed">): string | null {
  return e.files.length === 0 ? null : SAY().pill(e.files.length, e.added, e.removed);
}

/** Entries grouped by reply: a turn's `turnId` (else its own id) is the group key; newest group first, order inside kept. */
export function groupByReply(entries: readonly ChangeEntry[]): { key: string; entries: ChangeEntry[] }[] {
  const groups = new Map<string, ChangeEntry[]>();
  for (const e of entries) groups.set(e.turnId ?? e.id, [...(groups.get(e.turnId ?? e.id) ?? []), e]);
  return [...groups].map(([key, list]) => ({ key, entries: list }));
}

/** What one reply changed, shaped as the entry that opens it; `partial` when one of its turns was not tracked. */
export type ReplyEntry = ChangeEntry & { partial?: boolean };

/** Each file once with its counts added up, for rows from before the host sent a reply's net total. */
function addedUp(entries: readonly ChangeEntry[]): ReplyTotal {
  const files = new Map<string, ChangedFile>();
  for (const f of entries.flatMap((e) => e.files)) {
    const have = files.get(f.path);
    files.set(f.path, have ? { ...have, added: have.added + f.added, removed: have.removed + f.removed } : f);
  }
  return { files: [...files.values()], added: entries.reduce((n, e) => n + e.added, 0), removed: entries.reduce((n, e) => n + e.removed, 0) };
}

/** All entries of the reply to `userUuid` (its turn, the turns Claude started after a helper reported, its helpers, undos) as one; `entries` newest first. */
export function replyEntry(entries: readonly ChangeEntry[], userUuid: string): ReplyEntry | undefined {
  const mine = entries.filter((e) => (e.turnId ?? e.id) === userUuid);
  const turns = mine.filter((e) => e.kind === "turn");
  const done = mine.filter((e) => e.state === "done" && e.files.length > 0);
  const newest = done[0];
  const running = turns.find((e) => e.state === "open");
  if (running || !newest) return running ?? turns.find((e) => e.state === "untracked") ?? turns[0];
  const total = newest.reply ?? (done.length > 1 ? addedUp(done) : newest);
  return { ...newest, files: total.files, added: total.added, removed: total.removed, ...(turns.some((e) => e.state === "untracked") ? { partial: true } : {}) };
}

/** The one entry behind an answer's changes, which one Undo takes back whole; undefined when it has several, or was already undone in part. */
export function onlyPart(entries: readonly ChangeEntry[], reply: ReplyEntry): ChangeEntry | undefined {
  const key = reply.turnId ?? reply.id;
  const parts = entries.filter((e) => (e.turnId ?? e.id) === key && e.state === "done" && e.files.length > 0);
  const [one] = parts;
  return parts.length === 1 && one!.kind !== "undo" && !one!.reply ? one : undefined; // `reply`: the host knows of parts not loaded here
}

/** An entry's Undo in plain words: what it restores and, as far as known, what it leaves. */
export function undoReach(e: Pick<ChangeEntry, "files" | "kept">): string {
  const { merges = 0, commits = 0, messages = 0 } = e.kept ?? {};
  return SAY().reach(e.files.length, merges, commits, messages);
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
  /** What the reply to one owner message changed, all its entries together. */
  byTurn: (userUuid: string) => ReplyEntry | undefined;
  loadMore: () => void;
  reload: () => void;
  upsert: (entry: ChangeEntry) => void;
}

/** The entries on screen and where the next older page starts (null: none). */
interface Pages { entries: ChangeEntry[]; next: string | null }

/** A fresh first page over what is held: it replaces everything as new as itself, older pages the owner loaded stay. */
export function withPage(held: Pages, page: Pages): Pages {
  const older = page.next === null ? [] : held.entries.filter((e) => e.at < page.next!);
  return { entries: [...page.entries, ...older], next: older.length ? held.next : page.next };
}

/** A chat this page does not follow only reports its status; its turn's entry closes a moment later. */
const STATUS_SETTLE_MS = 1500;
const BURST_MS = 100;

/**
 * Calls `read` when the history may have changed: an entry closed (`changes`; of any project, so it is read, not taken over),
 * another chat went quiet, or the socket came back. Bursts are one read. Returns the way to stop.
 */
export function watchChanges(socket: Pick<ManagersSocket, "on">, read: () => void, settleMs = STATUS_SETTLE_MS): () => void {
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  const soon = (ms: number) => { clearTimeout(timers.get(ms)); timers.set(ms, setTimeout(read, ms)); };
  const burst = Math.min(BURST_MS, settleMs);
  const offs = [
    socket.on("ev", (f: { ev?: { type?: string } }) => { if (f.ev?.type === "changes") soon(burst); }),
    socket.on("status", (f: { status?: string }) => { if (f.status !== "working") soon(settleMs); }),
    socket.on("connection", (f: { up: boolean }) => { if (f.up) soon(burst); }),
  ];
  return () => { offs.forEach((off) => off()); timers.forEach((t) => clearTimeout(t)); };
}

type HeldChanges = Pages & { list?: ChangesList };
const NONE: HeldChanges = { entries: [], next: null };

/** A project's change history:the first page over REST, read again whenever a turn ends (`watchChanges`). */
export function useChanges(rootId: string | undefined, enabled = true): ChangesState {
  const socket = useManagersSocket();
  // One held answer per project: the list as last read, and the pages on screen.
  const at = rootId && enabled ? heldName("card:changes", rootId) : null;
  const held = useHeld<HeldChanges>(at);
  const { list, entries, next } = held.data ?? NONE;
  const update = useCallback((change: (held: HeldChanges) => HeldChanges) => {
    if (at !== null) hold(at, change((peek(heldKey(at))?.data as HeldChanges | undefined) ?? NONE));
  }, [at]);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useKeyEffect(() => setError(null), [rootId, enabled]);
  // `tick` (reload) refetches in place: the list stays on screen instead of flashing back to "loading".
  useEffect(() => {
    if (!rootId || !enabled) return;
    let alive = true;
    listChanges(rootId).then((r) => {
      if (!alive) return;
      update((h) => (r.available ? { list: { ...r, entries: [], next: null }, ...withPage(h, r) } : { ...h, list: r }));
      setError(null);
    }, (e: unknown) => alive && setError(whyFailed(e)));
    return () => { alive = false; };
  }, [rootId, enabled, tick, update]);

  const upsert = useCallback((entry: ChangeEntry) => update((h) => ({ ...h, entries: upsertEntry(h.entries, entry) })), [update]);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  useEffect(() => (rootId && enabled ? watchChanges(socket, reload) : undefined), [socket, rootId, enabled, reload]);

  const loadMore = useCallback(() => {
    if (!rootId || !next) return;
    listChanges(rootId, next).then((r) => { if (r.available) update((h) => ({ ...h, entries: r.entries.reduce(upsertEntry, h.entries), next: r.next })); }, (e: unknown) => setError(whyFailed(e)));
  }, [rootId, next, update]);

  return { list: list && (list.available ? { ...list, entries, next } : list), error, entries, byTurn: (id) => replyEntry(entries, id), loadMore, reload, upsert };
}
