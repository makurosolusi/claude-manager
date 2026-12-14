import { useCallback, useRef, useState } from "react";
import { plural } from "./format.ts";
import { whyOf } from "./managers.client.ts";
import { actionFailure, archiveStale, deleteChats, deletedText, emptyArchive, undoDelete, type TrashAnswer } from "./workspace.chats.clean.ts";
import { removeChats, restoreChats, type ChatPick } from "./workspace.recents.ts";

// What the Workspace rail does to chats beyond opening them: Archive, Delete (to the trash), Clean up, and the Undo toast each leaves.

/** Runs a rail action and reads the chats again (the rail's `act`). */
export type Act = (what: string, run: () => Promise<unknown>, then?: () => void) => void;
export interface Toast { text: string; undo?: () => Promise<unknown> }

const sessionsOf = (picks: readonly ChatPick[]) => picks.map((p) => p.sessionId);
/** Runs an archive or delete; a failure is reworded for the owner (actionFailure). */
const worded = <T,>(verb: "archive" | "delete", run: () => Promise<T>) => async (): Promise<T> => {
  try { return await run(); } catch (e) { throw new Error(actionFailure(verb, e), { cause: e }); }
};

/** The picks a delete may start (none already in flight), now marked in flight; empty for a repeat click. */
export function claimPicks(all: readonly ChatPick[], inFlight: Set<string>): ChatPick[] {
  const picks = all.filter((p) => !inFlight.has(p.sessionId));
  for (const p of picks) inFlight.add(p.sessionId);
  return picks;
}

export function useChatCleanup(act: Act, o: { root: string | undefined; chatId: string | undefined; onChanged?: () => void; /** Leaves the open chat when it was removed. */ leave: () => void; /** After any change (clear the selection). */ after: () => void; fail: (text: string) => void }) {
  const [toast, setToast] = useState<Toast | null>(null);
  /** Bumped when the Archived view's list is stale (a chat left it). */
  const [version, setVersion] = useState(0);
  const bump = () => setVersion((v) => v + 1);
  const left = (picks: readonly ChatPick[]) => { o.after(); if (picks.some((p) => p.id === o.chatId)) o.leave(); };

  /** Chats with a delete in flight: a second click (or a second Clear) skips them instead of asking the server twice. */
  const deleting = useRef(new Set<string>());
  const archive = (picks: ChatPick[]) => act("archive the chats", worded("archive", () => removeChats(picks)), () => {
    left(picks);
    const ids = sessionsOf(picks);
    setToast({ text: `Archived ${plural(ids.length, "chat")}.`, undo: () => restoreChats(ids) });
  });
  const del = (all: ChatPick[]) => {
    const picks = claimPicks(all, deleting.current);
    if (!picks.length) { if (!all.length) setToast({ text: "Nothing to delete." }); return; } // no request for an empty set or a repeat click
    let answer: TrashAnswer | undefined;
    const titles = new Map(picks.map((p) => [p.sessionId, p.title]));
    act("delete the chats", worded("delete", async () => {
      try { answer = await deleteChats(picks); } finally { for (const p of picks) deleting.current.delete(p.sessionId); }
    }), () => {
      left(picks.filter((p) => answer?.trashed.includes(p.sessionId)));
      bump();
      if (answer) setToast({ text: deletedText(answer, (id) => titles.get(id)), undo: answer.batch ? () => undoDelete(answer!.batch) : undefined });
    });
  };
  const undo = () => {
    const t = toast;
    setToast(null);
    t?.undo?.().then(() => { o.onChanged?.(); bump(); }, (e: unknown) => o.fail(`Could not undo: ${whyOf(e)}`));
  };
  const cleanStale = (days: number) => (o.root ? archiveStale(o.root, days) : Promise.reject(new Error("no project is open"))).then((r) => {
    setToast({ text: `Archived ${plural(r.archived, "chat")} idle more than ${days} days.`, undo: r.ids.length ? () => restoreChats(r.ids) : undefined });
    o.onChanged?.();
  });
  const emptyTrash = () => (o.root ? emptyArchive(o.root) : Promise.reject(new Error("no project is open"))).then((a) => {
    setToast({ text: deletedText(a), undo: a.trashed.length ? () => undoDelete(a.batch) : undefined });
    o.onChanged?.(); bump();
  });
  return { toast, dismiss: useCallback(() => setToast(null), []), version, archive, del, undo, cleanStale, emptyTrash };
}
