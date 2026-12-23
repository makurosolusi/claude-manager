import { useState } from "react";
import type { ChangeEntry } from "../../host/shadow.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { undoChange, undoReach, UNTRACKED_REPLY_NOTE } from "@/lib/workspace.changes.ts";
import { baseName, FilesError, whyFailed } from "@/lib/workspace.files.ts";

// The Undo of file changes, shared by the Changes tab and the line under an answer: it asks first with its reach in plain words,
// lists files changed since, and says how it went.

/** The whole-entry Undo button: a reply, a helper's work, one of your own saves, or an earlier undo. */
export const UNDO_ALL_LABEL: Record<ChangeEntry["kind"], string> = { turn: "Undo reply", worker: "Undo helper's changes", manual: "Undo this change", undo: "Undo the undo" };
const SHOWN_CONFLICTS = 5;

/** Why an Undo was refused, in the owner's words. */
function undoReason(e: unknown): string {
  if (e instanceof FilesError && e.code === "open") return "Claude is still working on this reply. You can undo it when it finishes.";
  if (e instanceof FilesError && e.code === "untracked") return `${UNTRACKED_REPLY_NOTE}, so there is nothing to undo.`;
  if (e instanceof FilesError && e.code === "host-down") return "Undo needs Claude's background service, which is off right now.";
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
    setMessage({ ok: true, text: "Undoing... this can take a while in a big project." });
    try {
      const r = await undoChange(root, { entryId, ...(path ? { path } : {}), ...(force ? { force } : {}) });
      if (r.conflicts.length > 0 && !r.entry) { setMessage(null); setPending({ entryId, path, conflicts: r.conflicts }); return; }
      if (r.entry) onEntry(r.entry);
      setPending(null);
      setMessage(null);
      onDone(r.undone.length === 1 ? "Undid 1 file" : `Undid ${r.undone.length} files`);
    } catch (e) {
      const conflicts = e instanceof FilesError && e.code === "changed-since" && Array.isArray(e.body.conflicts) ? (e.body.conflicts as string[]) : null;
      if (conflicts) { setMessage(null); setPending({ entryId, path, conflicts }); }
      else setMessage({ ok: false, text: undoReason(e) });
    } finally {
      setBusy(null);
    }
  };
  /** Asks first: a whole entry (`label`, its button) by its reach, or one file by name. */
  const ask = (e: ChangeEntry, path?: string, label: string = UNDO_ALL_LABEL[e.kind]) => setAsking(path
    ? { entryId: e.id, path, title: `Undo changes to ${baseName(path)}?`, body: `${path} goes back to how it was before this change. Other files stay as they are.` }
    : { entryId: e.id, title: `${label}?`, body: `${undoReach(e)} You can undo the undo afterwards.` });
  const confirm = () => { const a = asking; setAsking(null); if (a) void run(a.entryId, a.path); };
  return { busy, pending, asking, message, run, ask, confirm, dismissAsk: () => setAsking(null), cancel: () => setPending(null) };
}

/** The two questions of an Undo: its reach, then the files changed since. */
export function UndoDialogs({ undo, onConfirm }: { undo: ReturnType<typeof useUndo>; onConfirm?: () => void }) {
  const first = undo.pending?.conflicts.slice(0, SHOWN_CONFLICTS) ?? [];
  const more = (undo.pending?.conflicts.length ?? 0) - first.length;
  return (
    <>
      <ConfirmDialog
        open={undo.pending !== null}
        destructive
        title="Some files changed after Claude edited them"
        body={<>
          <p>Undoing now would replace your newer edits in:</p>
          <ul className="my-2 list-disc pl-5 font-mono text-xs">{first.map((c) => <li key={c} className="[overflow-wrap:anywhere]">{c}</li>)}</ul>
          {more > 0 && <p>and {more} more.</p>}
        </>}
        confirmLabel="Undo anyway"
        busy={undo.busy !== null}
        onConfirm={() => undo.pending && void undo.run(undo.pending.entryId, undo.pending.path, true)}
        onCancel={undo.cancel}
      />
      <ConfirmDialog open={undo.asking !== null} destructive title={undo.asking?.title ?? "Undo?"} body={undo.asking?.body ?? ""} confirmLabel="Undo changes" cancelLabel="Keep them"
        onConfirm={() => { undo.confirm(); onConfirm?.(); }} onCancel={undo.dismissAsk} />
    </>
  );
}
