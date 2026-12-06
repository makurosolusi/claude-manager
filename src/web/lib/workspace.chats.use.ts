import { useCallback, useState } from "react";
import { plural } from "./format.ts";
import { whyOf } from "./managers.client.ts";
import { archiveStale, deleteChats, deletedText, emptyArchive, undoDelete, type TrashAnswer } from "./workspace.chats.clean.ts";
import { removeChats, restoreChats, type ChatPick } from "./workspace.recents.ts";

// What the Workspace rail does to chats beyond opening them: Archive, Delete (to the trash), Clean up, and the Undo toast each leaves.

/** Runs a rail action and reads the chats again (the rail's `act`). */
export type Act = (what: string, run: () => Promise<unknown>, then?: () => void) => void;
export interface Toast { text: string; undo?: () => Promise<unknown> }

const sessionsOf = (picks: readonly ChatPick[]) => picks.flatMap((p) => (p.sessionId ? [p.sessionId] : []));

export function useChatCleanup(act: Act, o: { root: string | undefined; chatId: string | undefined; onChanged?: () => void; /** Leaves the open chat when it was removed. */ leave: () => void; /** After any change (clear the selection). */ after: () => void; fail: (text: string) => void }) {
  const [toast, setToast] = useState<Toast | null>(null);
  /** Bumped when the Archived view's list is stale (a chat left it). */
  const [version, setVersion] = useState(0);
  const bump = () => setVersion((v) => v + 1);
  const left = (picks: readonly ChatPick[]) => { o.after(); if (picks.some((p) => p.id === o.chatId)) o.leave(); };

  const archive = (picks: ChatPick[]) => act("archive the chats", () => removeChats(picks), () => {
    left(picks);
    const ids = sessionsOf(picks);
    setToast({ text: `Archived ${plural(ids.length, "chat")}.`, undo: () => restoreChats(ids) });
  });
  const del = (picks: ChatPick[]) => {
    let answer: TrashAnswer | undefined;
    act("delete the chats", async () => { answer = await deleteChats(picks); }, () => {
      left(picks); bump();
      if (answer) setToast({ text: deletedText(answer), undo: answer.trashed.length ? () => undoDelete(answer!.batch) : undefined });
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
