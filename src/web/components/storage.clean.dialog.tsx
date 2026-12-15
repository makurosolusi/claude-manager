import { useEffect, useId, useRef, useState } from "react";
import { ORPHAN_KEEP_DAYS, type CleanPreview, type CleanReason } from "../../attachments/storage.types.ts";
import { heldText } from "@/components/storage.panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { fmtInt, plural } from "@/lib/format.ts";
import { fmtBytes, machineError } from "@/lib/machine.ts";
import { cleanPreview } from "@/lib/storage.client.ts";

const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
/** The "Older than" choices, in days. */
export const CLEAN_DAYS = [7, 30, 90, 365] as const;

export const REASON_TEXT: Record<CleanReason, string> = {
  deleted: "you deleted it",
  orphan: "no chat shows it",
  unreferenced: "no message uses it",
};

/** What the preview says above its list. */
export function previewText(p: CleanPreview): string {
  if (p.count === 0) return "Nothing to delete with this setting.";
  return `Deletes ${plural(p.count, "image")}, frees ${fmtBytes(p.bytes)}. This can't be undone.`;
}

interface Props { open: boolean; busy: boolean; onConfirm: (days: number) => void; onCancel: () => void }

/** Delete older than…: pick the age, see what goes (up to 100, with why) and what is kept, then Delete permanently. */
export function StorageCleanDialog({ open, busy, onConfirm, onCancel }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [days, setDays] = useState<number>(CLEAN_DAYS[1]);
  const [preview, setPreview] = useState<CleanPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setPreview(null);
    setError(null);
    cleanPreview(days, "all").then((p) => live && setPreview(p), (e: unknown) => live && setError(`Could not check: ${machineError(e)}`));
    return () => { live = false; };
  }, [open, days]);
  return (
    <dialog ref={ref} aria-labelledby={`${id}-t`} onCancel={(e) => { e.preventDefault(); if (!busy) onCancel(); }} className={`m-auto w-[min(32rem,calc(100vw-2rem))] rounded-lg border border-border bg-card p-5 text-card-foreground shadow-lg backdrop:bg-black/50 ${FOCUS}`}>
      <h2 id={`${id}-t`} className="text-base font-semibold">Delete chat images older than…</h2>
      <p className="mt-2 text-sm text-muted-foreground">Only images no live chat shows: ones you deleted, and those no chat shows any more (after {ORPHAN_KEEP_DAYS} days). Archived chats keep theirs, and chats in the trash keep theirs until those chats are purged.</p>
      <label className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        Older than
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} disabled={busy} className={`h-11 rounded-md border border-input bg-background px-2 text-sm sm:h-8 ${FOCUS}`}>
          {CLEAN_DAYS.map((d) => <option key={d} value={d}>{d} days</option>)}
        </select>
      </label>
      <div className="mt-3 flex flex-col gap-2 text-sm" aria-live="polite">
        {!preview && !error && <p role="status" className="text-muted-foreground">Checking…</p>}
        {error && <p role="alert" className="text-tone-danger-fg">{error}</p>}
        {preview && <PreviewBody p={preview} />}
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button type="button" variant="outline" autoFocus disabled={busy} onClick={onCancel} className={FOCUS}>Cancel</Button>
        {preview && preview.count > 0 && <Button type="button" variant="destructive" disabled={busy} onClick={() => onConfirm(days)} className={FOCUS}>{busy ? "Working…" : "Delete permanently"}</Button>}
      </div>
    </dialog>
  );
}

/** The preview: count and size, the files with why each goes, and how many a live chat keeps. */
export function PreviewBody({ p }: { p: CleanPreview }) {
  return (
    <>
      <p>{previewText(p)}</p>
      {p.items.length > 0 && (
        <ul className="max-h-48 overflow-auto rounded-md border bg-muted/40 p-2 text-xs">
          {p.items.map((it) => <li key={it.sha}>{it.title ?? "Image"} · {fmtBytes(it.bytes)} · {REASON_TEXT[it.reason]}</li>)}
          {p.more && <li className="text-muted-foreground">And {fmtInt(p.count - p.items.length)} more.</li>}
        </ul>
      )}
      {p.keptReferenced > 0 && <p className="text-muted-foreground">{plural(p.keptReferenced, "image")} kept: a chat still shows them.</p>}
      {p.heldByTrashedChats.files > 0 && <p className="text-muted-foreground">{heldText(p.heldByTrashedChats)}</p>}
    </>
  );
}
