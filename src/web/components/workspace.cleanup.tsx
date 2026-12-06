import { useEffect, useId, useRef, useState } from "react";
import { Archive, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { Button } from "@/components/ui/button.tsx";
import { plural } from "@/lib/format.ts";
import { whyOf } from "@/lib/managers.client.ts";
import { CLEANUP_DAYS, cleanupPreview, type CleanupPreview } from "@/lib/workspace.chats.clean.ts";

interface Props {
  open: boolean; root: string | undefined; projectName: string | undefined;
  /** Archive the project's chats idle more than `days`. */ onArchive: (days: number) => Promise<unknown>;
  /** Move every archived chat to the trash. */ onEmpty: () => Promise<unknown>;
  onClose: () => void;
}

const ACTION = `flex min-h-9 w-full items-center gap-2 rounded-md border px-3 text-left text-sm hover:bg-accent disabled:pointer-events-none disabled:opacity-50 max-sm:min-h-11 ${FOCUS}`;

/** "Clean up…": archive chats idle for 7 or 30 days (with the count first), or empty the archive (asks first). Native dialog, all buttons. */
export function CleanupDialog({ open, root, projectName, onArchive, onEmpty, onClose }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [preview, setPreview] = useState<CleanupPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [askEmpty, setAskEmpty] = useState(false);
  useEffect(() => {
    const d = ref.current;
    if (open && d && !d.open) d.showModal();
    else if (!open && d?.open) d.close();
    if (!open || !root) return;
    let alive = true;
    setPreview(null); setError(null);
    cleanupPreview(root).then((p) => { if (alive) setPreview(p); }, (e: unknown) => { if (alive) setError(`Could not count the chats: ${whyOf(e)}`); });
    return () => { alive = false; };
  }, [open, root]);
  const run = (go: () => Promise<unknown>) => {
    setBusy(true);
    go().then(onClose, (e: unknown) => setError(whyOf(e))).finally(() => setBusy(false));
  };
  return (
    <>
      <dialog ref={ref} aria-labelledby={`${id}-t`} onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }}
        className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-lg border border-border bg-card p-5 text-card-foreground shadow-lg backdrop:bg-black/50">
        <h2 id={`${id}-t`} className="text-base font-semibold">Clean up{projectName ? ` ${projectName}` : ""}</h2>
        <p className="mt-1 text-sm text-muted-foreground">Chats with an open session, and pinned chats, are left alone. Archived chats can be restored; deleted ones can be undone right after.</p>
        <div className="mt-3 flex flex-col gap-2">
          {CLEANUP_DAYS.map((n) => {
            const count = preview?.stale[String(n)];
            return (
              <button key={n} type="button" disabled={busy || !count} onClick={() => run(() => onArchive(n))} className={ACTION}>
                <Archive aria-hidden className="size-4 flex-none text-muted-foreground" />
                <span className="flex-1">Archive chats idle more than {n} days</span>
                <span className="text-xs text-muted-foreground tabular-nums">{count === undefined ? "…" : plural(count, "chat")}</span>
              </button>
            );
          })}
          <button type="button" disabled={busy || !preview?.archived} onClick={() => setAskEmpty(true)} className={`${ACTION} text-tone-danger-fg`}>
            <Trash2 aria-hidden className="size-4 flex-none" />
            <span className="flex-1">Empty archive</span>
            <span className="text-xs tabular-nums">{preview ? plural(preview.archived, "chat") : "…"}</span>
          </button>
        </div>
        {error && <p role="alert" className="mt-2 text-xs text-tone-danger-fg">{error}</p>}
        <div className="mt-4 flex justify-end"><Button type="button" variant="outline" onClick={onClose} disabled={busy}>Close</Button></div>
      </dialog>
      <ConfirmDialog open={askEmpty} destructive busy={busy} title="Empty the archive?" confirmLabel="Delete archived chats" onCancel={() => setAskEmpty(false)}
        body={`${plural(preview?.archived ?? 0, "archived chat")} move to the trash. You can undo right after; the transcripts are not erased.`}
        onConfirm={() => { setAskEmpty(false); run(onEmpty); }} />
    </>
  );
}
