import { useCallback, useRef, useState } from "react";
import { words } from "../../lang/lang.ts";
import { fmtInt, plural } from "./format.ts";
import { whyOf } from "./managers.client.ts";
import { actionFailure, archiveStale, deleteArchived, deleteChats, deletedText, undoDelete, type TrashAnswer } from "./workspace.chats.clean.ts";
import { keepNames, removeChats, restoreChats, type ChatPick } from "./workspace.recents.ts";

// What the Workspace does to chats beyond opening them, from the chat list and from the header's menu: Archive, Delete for good,
// "Archive older chats…", and the Undo toast each leaves.

const SAY = words(
  {
    archived: (n: number, busy: number) => `Archived ${plural(n, "chat")}.${busy ? ` Claude stops working in ${n === 1 ? "it" : busy === n ? "them" : `${busy} of them`}.` : ""}`,
    what: { archive: "archive the chats", del: "delete the chats", delArchived: "delete the archived chats" },
    nothing: "Nothing to delete.", noUndo: (why: string) => `Could not undo: ${why}`,
    idle: (n: number, days: number) => `Archived ${plural(n, "chat")} idle more than ${days} days.`,
  },
  {
    archived: (n, busy) => `${fmtInt(n)} chat diarsipkan.${busy ? ` Claude berhenti bekerja di ${n === 1 ? "chat itu" : busy === n ? "semuanya" : `${fmtInt(busy)} di antaranya`}.` : ""}`,
    what: { archive: "mengarsipkan chat", del: "menghapus chat", delArchived: "menghapus chat di Archive" },
    nothing: "Tidak ada yang bisa dihapus.", noUndo: (why) => `Tidak bisa dibatalkan: ${why}`,
    idle: (n, days) => `${fmtInt(n)} chat yang diam lebih dari ${days} hari diarsipkan.`,
  },
);

/** Runs an action and reads the chats again (the rail's `act`). */
export type Act = (what: string, run: () => Promise<unknown>, then?: () => void) => void;
export interface Toast { text: string; undo?: () => Promise<unknown>; /** Where he was, when the change took him off that chat: Undo goes back there. */ back?: string }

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

/** "Archived 2 chats.", and that Claude stops in the ones it was busy in. */
export function archivedText(picks: readonly ChatPick[]): string {
  return SAY().archived(picks.length, picks.filter((p) => p.busy).length);
}

export function useChatCleanup(act: Act, o: { root: string | undefined; chatId: string | undefined; onChanged?: () => void; /** Leaves the open chat when it was removed. */ leave: () => void; /** After any change (clear the selection). */ after?: () => void; fail: (text: string) => void }) {
  const [toast, setToast] = useState<Toast | null>(null);
  /** Bumped when the Archived view's list is stale (a chat left it). */
  const [version, setVersion] = useState(0);
  const bump = () => setVersion((v) => v + 1);
  /** Where he was, when the open chat is among them. */
  const left = (picks: readonly ChatPick[]): string | undefined => {
    o.after?.();
    if (!picks.some((p) => p.id === o.chatId)) return undefined;
    const from = location.hash;
    o.leave();
    return from;
  };

  /** Chats with a delete in flight: a second click skips them instead of asking the server twice. */
  const deleting = useRef(new Set<string>());
  const archive = (picks: ChatPick[]) => act(SAY().what.archive, worded("archive", () => removeChats(picks)), () => {
    keepNames(picks);
    const back = left(picks);
    const ids = sessionsOf(picks);
    setToast({ text: archivedText(picks), undo: () => restoreChats(ids), back });
  });
  const del = (all: ChatPick[]) => {
    const picks = claimPicks(all, deleting.current);
    if (!picks.length) { if (!all.length) setToast({ text: SAY().nothing }); return; } // no request for an empty set or a repeat click
    let answer: TrashAnswer | undefined;
    const titles = new Map(picks.map((p) => [p.sessionId, p.title]));
    act(SAY().what.del, worded("delete", async () => {
      try { answer = await deleteChats(picks); } finally { for (const p of picks) deleting.current.delete(p.sessionId); }
    }), () => {
      left(picks.filter((p) => answer?.trashed.includes(p.sessionId)));
      bump();
      if (answer) setToast({ text: deletedText(answer, (id) => titles.get(id)), undo: answer.batch ? () => undoDelete(answer!.batch) : undefined });
    });
  };
  const undo = () => {
    const t = toast;
    const away = location.hash;
    setToast(null);
    t?.undo?.().then(() => { o.onChanged?.(); bump(); if (t.back && location.hash === away && !new URLSearchParams(away.split("?")[1]).get("chat")) location.hash = t.back; }, (e: unknown) => o.fail(SAY().noUndo(whyOf(e))));
  };
  const archiveOlder = (days: number) => (o.root ? archiveStale(o.root, days) : Promise.reject(new Error("no project is open"))).then((r) => {
    setToast({ text: SAY().idle(r.archived, days),undo: r.ids.length ? () => restoreChats(r.ids) : undefined });
    o.onChanged?.(); bump();
  });
  const deleteAllArchived = () => act(SAY().what.delArchived, worded("delete", () => (o.root ? deleteArchived(o.root) : Promise.reject(new Error("no project is open"))).then((a) => {
    setToast({ text: deletedText(a), undo: a.trashed.length ? () => undoDelete(a.batch) : undefined });
    bump();
  })));
  return { toast, dismiss: useCallback(() => setToast(null), []), version, archive, del, undo, archiveOlder, deleteAllArchived };
}
