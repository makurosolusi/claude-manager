import { useCallback, useMemo, useState, type ReactNode } from "react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { fmtInt, plural } from "@/lib/format.ts";
import { archiveDoneText, archiveFailure, archiveSessions, forgetSessions, unarchiveDoneText, unarchiveSessions, type ArchiveOp } from "@/lib/sessions.archive.ts";
import { words } from "../../lang/lang.ts";

interface FlowNotice { tone: "success" | "danger"; text: string; undo?: { op: ArchiveOp; ids: readonly string[] } }

const SAY = words(
  {
    undone: "Undone.", undo: "Undo", title: (n: number) => `Delete ${plural(n, "session")} from claude-manager?`,
    body: "Their usage history is removed from the dashboard and won't be imported again. Claude Code's own transcripts are not touched, so", still: "still works.", confirm: "Delete permanently",
  },
  {
    undone: "Sudah dibatalkan.", undo: "Batalkan", title: (n) => `Hapus ${fmtInt(n)} session dari claude-manager?`,
    body: "Riwayat pemakaiannya dihapus dari dashboard dan tidak akan diimpor lagi. Transkrip milik Claude Code tidak disentuh, jadi", still: "tetap bisa dipakai.", confirm: "Hapus permanen",
  },
);

const OPPOSITE:Record<ArchiveOp, ArchiveOp> = { archive: "unarchive", unarchive: "archive" };

/** Archive / Unarchive (reversible, so no confirm: a notice offers Undo) and Delete permanently (confirmed) for the Sessions page. `onWritten` refetches and clears the selection. */
export function useArchiveFlow({ onWritten }: { onWritten: () => void }) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<FlowNotice | null>(null);
  const [forget, setForget] = useState<readonly string[] | null>(null);
  const close = useCallback(() => setNotice(null), []);

  /** `keptEmpty`: picked empty rows left out of an unarchive (the empty rule keeps them archived), named in the notice. */
  const move = async (op: ArchiveOp, ids: readonly string[], undone = false, keptEmpty = 0) => {
    setBusy(true);
    try {
      const res = await (op === "archive" ? archiveSessions : unarchiveSessions)(ids);
      const text = op === "archive" ? archiveDoneText("Archived", res.archived) : unarchiveDoneText(res.unarchived, keptEmpty);
      setNotice(undone ? { tone: "success", text: SAY().undone } : { tone: "success", text, undo: { op: OPPOSITE[op], ids } });
      onWritten();
    } catch (err) {
      setNotice({ tone: "danger", text: archiveFailure(err, ids).text });
    } finally {
      setBusy(false);
    }
  };

  const confirmForget = async () => {
    const ids = forget;
    if (!ids) return;
    setBusy(true);
    try {
      const res = await forgetSessions(ids);
      setNotice({ tone: "success", text: archiveDoneText("Deleted", res.forgotten) }); // no Undo: the rows are gone
      onWritten();
    } catch (err) {
      setNotice({ tone: "danger", text: archiveFailure(err, ids).text });
      onWritten(); // a 409 means the list on screen is out of date
    } finally {
      setBusy(false);
      setForget(null);
    }
  };

  // Memoized so the bar's 8s auto-dismiss is not re-armed by unrelated renders (live refresh, clock ticks).
  const noticeEl: ReactNode = useMemo(() => notice && (
    <NoticeBar tone={notice.tone} onClose={close}>
      <span className="inline-flex flex-wrap items-center gap-2">
        {notice.text}
        {notice.undo && <Button size="xs" variant="outline" disabled={busy} onClick={() => move(notice.undo!.op, notice.undo!.ids, true)}>{SAY().undo}</Button>}
      </span>
    </NoticeBar>
  ), [notice, busy]);

  const dialog = (
    <ConfirmDialog
      open={forget !== null}
      destructive
      busy={busy}
      title={SAY().title(forget?.length ?? 0)}
      body={<>{SAY().body} <code className="font-mono text-xs">claude --resume</code> {SAY().still}</>}
      confirmLabel={SAY().confirm}
      onConfirm={confirmForget}
      onCancel={() => setForget(null)}
    />
  );
  return { archive: (ids: readonly string[]) => move("archive", ids), unarchive: (ids: readonly string[], keptEmpty = 0) => move("unarchive", ids, false, keptEmpty), askForget: setForget, busy, notice: noticeEl, dialog };
}
