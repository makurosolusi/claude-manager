import { useState } from "react";
import type { ChangeEntry } from "../../host/shadow.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { undoChange, undoReach, untrackedReplyNote } from "@/lib/workspace.changes.ts";
import { baseName, FilesError, whyFailed } from "@/lib/workspace.files.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    all: { turn: "Undo reply", worker: "Undo helper's changes", manual: "Undo this change", undo: "Undo the undo" },
    open: "Claude is still working on this reply. You can undo it when it finishes.",
    untracked: (note: string) => `${note}, so there is nothing to undo.`,
    hostDown: "Undo needs Claude's background service, which is off right now.",
    undoing: "Undoing... this can take a while in a big project.",
    undid: (n: number) => (n === 1 ? "Undid 1 file" : `Undid ${n} files`),
    fileTitle: (name: string) => `Undo changes to ${name}?`,
    fileBody: (path: string) => `${path} goes back to how it was before this change. Other files stay as they are.`,
    askTitle: (label: string) => `${label}?`,
    askBody: (reach: string) => `${reach} You can undo the undo afterwards.`,
    conflictTitle: "Some files changed after Claude edited them",
    conflictBody: "Undoing now would replace your newer edits in:",
    more: (n: number) => `and ${n} more.`,
    anyway: "Undo anyway",
    cancel: "Cancel",
    fallbackTitle: "Undo?",
    confirm: "Undo changes",
    keep: "Keep them",
  },
  {
    all: { turn: "Batalkan balasan ini", worker: "Batalkan perubahan pembantu", manual: "Batalkan perubahan ini", undo: "Batalkan pembatalan" },
    open: "Claude masih mengerjakan balasan ini. Bisa dibatalkan setelah selesai.",
    untracked: (note) => `${note}, jadi tidak ada yang bisa dibatalkan.`,
    hostDown: "Membatalkan butuh layanan latar belakang Claude, yang sedang mati.",
    undoing: "Membatalkan... di proyek besar bisa agak lama.",
    undid: (n) => `Perubahan di ${fmtInt(n)} file dibatalkan`,
    fileTitle: (name) => `Batalkan perubahan pada ${name}?`,
    fileBody: (path) => `${path} kembali seperti sebelum perubahan ini. File lain tidak disentuh.`,
    askTitle: (label) => `${label}?`,
    askBody: (reach) => `${reach} Pembatalan ini bisa dibatalkan nanti.`,
    conflictTitle: "Sebagian file berubah setelah diedit Claude",
    conflictBody: "Kalau dibatalkan sekarang, perubahan Anda yang lebih baru akan tertimpa di:",
    more: (n) => `dan ${fmtInt(n)} lainnya.`,
    anyway: "Tetap batalkan",
    cancel: "Tidak jadi",
    fallbackTitle: "Batalkan?",
    confirm: "Batalkan perubahan",
    keep: "Biarkan saja",
  },
);

// The Undo of file changes, shared by the Changes tab and the line under an answer: it asks first with its reach in plain words,
// lists files changed since, and says how it went.

/** The whole-entry Undo button: a reply, a helper's work, one of your own saves, or an earlier undo. */
export const undoAllLabel = (kind: ChangeEntry["kind"]): string => SAY().all[kind];
const SHOWN_CONFLICTS = 5;

/** Why an Undo was refused, in the owner's words. */
function undoReason(e: unknown): string {
  if (e instanceof FilesError && e.code === "open") return SAY().open;
  if (e instanceof FilesError && e.code === "untracked") return SAY().untracked(untrackedReplyNote());
  if (e instanceof FilesError && e.code === "host-down") return SAY().hostDown;
  return whyFailed(e);
}

interface Pending { entryId: string; path?: string; conflicts: string[] }
/** An Undo waiting for the owner's yes: what it puts back, in plain words. */
interface Asking { entryId: string; path?: string; title: string; body: string }

/** Undo for a file or a whole reply, after a plain-words confirm; files changed since are listed and only replaced after "Undo anyway". */
export function useUndo(root: string, onEntry: (e: ChangeEntry) => void, onDone: (text: string) => void) {
  const [busy, setBusy] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const run = async (entryId: string, path?: string, force?: boolean) => {
    setBusy(`${entryId}:${path ?? ""}`);
    setMessage({ ok: true, text: SAY().undoing });
    try {
      const r = await undoChange(root, { entryId, ...(path ? { path } : {}), ...(force ? { force } : {}) });
      if (r.conflicts.length > 0 && !r.entry) { setMessage(null); setPending({ entryId, path, conflicts: r.conflicts }); return; }
      if (r.entry) onEntry(r.entry);
      setPending(null);
      setMessage(null);
      onDone(SAY().undid(r.undone.length));
    } catch (e) {
      const conflicts = e instanceof FilesError && e.code === "changed-since" && Array.isArray(e.body.conflicts) ? (e.body.conflicts as string[]) : null;
      if (conflicts) { setMessage(null); setPending({ entryId, path, conflicts }); }
      else setMessage({ ok: false, text: undoReason(e) });
    } finally {
      setBusy(null);
    }
  };
  /** Asks first: a whole entry (`label`, its button) by its reach, or one file by name. */
  const ask = (e: ChangeEntry, path?: string, label: string = undoAllLabel(e.kind)) => setAsking(path
    ? { entryId: e.id, path, title: SAY().fileTitle(baseName(path)), body: SAY().fileBody(path) }
    : { entryId: e.id, title: SAY().askTitle(label), body: SAY().askBody(undoReach(e)) });
  const confirm = () => { const a = asking; setAsking(null); if (a) void run(a.entryId, a.path); };
  return { busy, pending, asking, message, run, ask, confirm, dismissAsk: () => setAsking(null), cancel: () => setPending(null) };
}

/** The two questions of an Undo: its reach, then the files changed since. */
export function UndoDialogs({ undo, onConfirm }: { undo: ReturnType<typeof useUndo>; onConfirm?: () => void }) {
  const first = undo.pending?.conflicts.slice(0, SHOWN_CONFLICTS) ?? [];
  const more = (undo.pending?.conflicts.length ?? 0) - first.length;
  const t = SAY();
  return (
    <>
      <ConfirmDialog
        open={undo.pending !== null}
        destructive
        title={t.conflictTitle}
        body={<>
          <p>{t.conflictBody}</p>
          <ul className="my-2 list-disc pl-5 font-mono text-xs">{first.map((c) => <li key={c} className="[overflow-wrap:anywhere]">{c}</li>)}</ul>
          {more > 0 && <p>{t.more(more)}</p>}
        </>}
        confirmLabel={t.anyway}
        cancelLabel={t.cancel}
        busy={undo.busy !== null}
        onConfirm={() => undo.pending && void undo.run(undo.pending.entryId, undo.pending.path, true)}
        onCancel={undo.cancel}
      />
      <ConfirmDialog open={undo.asking !== null} destructive title={undo.asking?.title ?? t.fallbackTitle} body={undo.asking?.body ?? ""} confirmLabel={t.confirm} cancelLabel={t.keep}
        onConfirm={() => { undo.confirm(); onConfirm?.(); }} onCancel={undo.dismissAsk} />
    </>
  );
}
