import { useEffect, useRef, useState } from "react";
import { HardDrive } from "lucide-react";
import type { ConnBackupView } from "../../claude/connections.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { TAP } from "@/components/claude.ui.tsx";
import { Button } from "@/components/ui/button.tsx";
import { loadBackups } from "@/lib/claude.connection.ts";
import { focusInitial } from "@/lib/dialog.focus.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { CONN_SAY } from "@/lib/claude.connection.words.ts";
import { fmtTime } from "@/lib/format.ts";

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
      loadBackups().then(setRows, (e: unknown) => setError(COULDNT()(CONN_SAY().loadBackups, (e as Error).message)));
    } else if (!open && d.open) d.close();
  }, [open]);
  const t = CONN_SAY();
  return (
    <>
      <dialog ref={ref} aria-label={t.backupsLabel}onCancel={(e) => { e.preventDefault(); onClose(); }}
        className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-lg border border-border bg-card p-5 text-card-foreground shadow-lg backdrop:bg-black/50">
        <h2 className="flex items-center gap-1.5 text-base font-semibold"><HardDrive aria-hidden className="size-4 shrink-0 text-muted-foreground" />{t.backups}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{t.backupsNote}</p>
        {error && <p role="alert" className="mt-2 text-sm text-tone-danger-fg">{error}</p>}
        {!error && rows === null && <p role="status" className="mt-2 text-sm text-muted-foreground">{t.loading}</p>}
        {rows?.length === 0 && <p className="mt-2 text-sm text-muted-foreground">{t.noBackups}</p>}
        {rows && rows.length > 0 && (
          <ul className="mt-2 flex max-h-[50dvh] flex-col gap-1 overflow-y-auto rounded-md bg-foreground/[0.04] text-sm">
            {rows.map((b) => (
              <li key={b.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span>{fmtTime(b.at)}</span>
                  <span className="truncate text-xs text-muted-foreground">{b.names.length ? b.names.map((n, i) => `${n}${b.fingerprints[i] ? ` ${b.fingerprints[i]}` : ""}`).join(", ") : t.emptyList}</span>
                </span>
                <Button size="xs" variant="outline" disabled={busy} className={TAP} aria-label={t.restoreOf(b.at)} onClick={() => setAsk(b)}>{t.restore}</Button>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-4 flex justify-end"><Button variant="outline" className={TAP} onClick={onClose}>{t.close}</Button></div>
      </dialog>
      <ConfirmDialog
        open={ask !== null} title={t.restoreTitle} body={t.restoreBody} confirmLabel={t.restore} busy={busy}
        onCancel={() => setAsk(null)} onConfirm={() => { const b = ask; setAsk(null); if (b) onRestore(b.id); }}
      />
    </>
  );
}
