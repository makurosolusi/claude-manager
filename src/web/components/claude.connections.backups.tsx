import { useEffect, useRef, useState } from "react";
import type { ConnBackupView } from "../../claude/connections.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { TAP } from "@/components/claude.ui.tsx";
import { Button } from "@/components/ui/button.tsx";
import { loadBackups } from "@/lib/claude.connection.ts";
import { focusInitial } from "@/lib/dialog.focus.ts";
import { couldnt } from "@/lib/error.copy.ts";

/** Backups of the list (the last 5, written before every change); Restore asks first and goes through `onRestore`. */
export function BackupsDialog({ open, busy, onClose, onRestore }: { open: boolean; busy: boolean; onClose: () => void; onRestore: (id: string) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [rows, setRows] = useState<ConnBackupView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState<ConnBackupView | null>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      focusInitial(d, d.querySelector("button"));
      setRows(null);
      setError(null);
      loadBackups().then(setRows, (e: unknown) => setError(couldnt("load the backups", (e as Error).message)));
    } else if (!open && d.open) d.close();
  }, [open]);
  return (
    <>
      <dialog ref={ref} aria-label="Connection backups" onCancel={(e) => { e.preventDefault(); onClose(); }}
        className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-lg border border-border bg-card p-5 text-card-foreground shadow-lg backdrop:bg-black/50">
        <h2 className="text-base font-semibold">Backups</h2>
        <p className="mt-1 text-sm text-muted-foreground">A copy of the list is kept before every change. Tokens are not shown here, only names and fingerprints.</p>
        {error && <p role="alert" className="mt-2 text-sm text-tone-danger-fg">{error}</p>}
        {!error && rows === null && <p role="status" className="mt-2 text-sm text-muted-foreground">Loading…</p>}
        {rows?.length === 0 && <p className="mt-2 text-sm text-muted-foreground">No backups yet.</p>}
        {rows && rows.length > 0 && (
          <ul className="mt-2 max-h-[50dvh] divide-y overflow-y-auto rounded-md border text-sm">
            {rows.map((b) => (
              <li key={b.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span>{new Date(b.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</span>
                  <span className="truncate text-xs text-muted-foreground">{b.names.length ? b.names.map((n, i) => `${n}${b.fingerprints[i] ? ` ${b.fingerprints[i]}` : ""}`).join(", ") : "Empty list"}</span>
                </span>
                <Button size="xs" variant="outline" disabled={busy} className={TAP} aria-label={`Restore the backup of ${b.at}`} onClick={() => setAsk(b)}>Restore</Button>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-4 flex justify-end"><Button variant="outline" className={TAP} onClick={onClose}>Close</Button></div>
      </dialog>
      <ConfirmDialog
        open={ask !== null} title="Restore this backup?" body="The current list is backed up first, then replaced by this one. Chats already running keep their connection." confirmLabel="Restore" busy={busy}
        onCancel={() => setAsk(null)} onConfirm={() => { const b = ask; setAsk(null); if (b) onRestore(b.id); }}
      />
    </>
  );
}
