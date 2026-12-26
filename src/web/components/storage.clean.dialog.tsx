import { useEffect, useId, useRef, useState } from "react";
import { ORPHAN_KEEP_DAYS, type CleanPreview, type CleanReason, type FileTotals } from "../../attachments/storage.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { fmtInt, plural } from "@/lib/format.ts";
import { fmtBytes, machineError } from "@/lib/machine.ts";
import { cleanPreview } from "@/lib/storage.client.ts";
import { words } from "../../lang/lang.ts";

const FOCUS = "focus-ring";
/** The "Older than" choices, in days. */
export const CLEAN_DAYS = [7, 30, 90, 365] as const;

export const REASON_TEXT = words<Record<CleanReason, string>>(
  { deleted: "you deleted it", orphan: "no chat shows it", unreferenced: "no message uses it" },
  { deleted: "Anda hapus", orphan: "tidak tampil di chat", unreferenced: "tidak dipakai pesan" },
);

const SAY = words(
  {
    nothing: "Nothing to delete with this setting.", deletes: (n: number, size: string) => `Deletes ${plural(n, "image")}, frees ${size}. This can't be undone.`,
    checkFailed: (why: string) => `Could not check: ${why}`, title: "Delete chat images older than…",
    scope: (days: number) => `Only images no live chat shows: ones you deleted, and those no chat shows any more (after ${days} days). Archived chats keep theirs, and deleted chats keep theirs until those chats are purged.`,
    olderThan: "Older than", days: (n: number) => `${n} days`, checking: "Checking…", cancel: "Cancel", working: "Working…", remove: "Delete permanently",
    image: "Image", more: (n: string) => `And ${n} more.`, kept: (n: number) => `${plural(n, "image")} kept: a chat still shows them.`,
    held: (n: number, size: string) => `${plural(n, "image")} (${size}) held by deleted chats; freed when those chats are purged.`,
  },
  {
    nothing: "Tidak ada yang perlu dihapus dengan pilihan ini.", deletes: (n: number, size: string) => `Menghapus ${n} gambar, membebaskan ${size}. Ini tidak bisa dibatalkan.`,
    checkFailed: (why: string) => `Gagal memeriksa: ${why}`, title: "Hapus gambar chat yang lebih lama dari…",
    scope: (days: number) => `Hanya gambar yang tidak tampil di chat aktif: yang Anda hapus, dan yang tidak tampil di chat mana pun lagi (setelah ${days} hari). Chat yang diarsipkan tetap menyimpan gambarnya, begitu juga chat yang dihapus sampai dibuang permanen.`,
    olderThan: "Lebih lama dari", days: (n: number) => `${n} hari`, checking: "Memeriksa…", cancel: "Tidak jadi", working: "Sedang diproses…", remove: "Hapus permanen",
    image: "Gambar", more: (n: string) => `Dan ${n} lagi.`, kept: (n: number) => `${n} gambar dipertahankan: masih tampil di chat.`,
    held: (n: number, size: string) => `${n} gambar (${size}) masih disimpan chat yang dihapus; dibebaskan saat chat itu dibuang permanen.`,
  },
);

/** "N images (X MB) held by deleted chats; freed when those chats are purged." */
const heldText = (t: FileTotals): string => SAY().held(t.files, fmtBytes(t.bytes));

/** What the preview says above its list. */
export function previewText(p: CleanPreview): string {
  if (p.count === 0) return SAY().nothing;
  return SAY().deletes(p.count, fmtBytes(p.bytes));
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
    cleanPreview(days, "all").then((p) => live && setPreview(p), (e: unknown) => live && setError(SAY().checkFailed(machineError(e))));
    return () => { live = false; };
  }, [open, days]);
  const t = SAY();
  return (
    <dialog ref={ref} aria-labelledby={`${id}-t`} onCancel={(e) => { e.preventDefault(); if (!busy) onCancel(); }} className={`m-auto w-[min(32rem,calc(100vw-2rem))] rounded-lg border border-border bg-card p-5 text-card-foreground shadow-lg backdrop:bg-black/50 ${FOCUS}`}>
      <h2 id={`${id}-t`} className="text-base font-semibold">{t.title}</h2>
      <p className="mt-2 text-sm text-muted-foreground">{t.scope(ORPHAN_KEEP_DAYS)}</p>
      <label className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        {t.olderThan}
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} disabled={busy} className={`h-11 rounded-md border border-input bg-background px-2 text-sm sm:h-8 ${FOCUS}`}>
          {CLEAN_DAYS.map((d) => <option key={d} value={d}>{t.days(d)}</option>)}
        </select>
      </label>
      <div className="mt-3 flex flex-col gap-2 text-sm" aria-live="polite">
        {!preview && !error && <p role="status" className="text-muted-foreground">{t.checking}</p>}
        {error && <p role="alert" className="text-tone-danger-fg">{error}</p>}
        {preview && <PreviewBody p={preview} />}
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button type="button" variant="outline" autoFocus disabled={busy} onClick={onCancel} className={FOCUS}>{t.cancel}</Button>
        {preview && preview.count > 0 && <Button type="button" variant="destructive" disabled={busy} onClick={() => onConfirm(days)} className={FOCUS}>{busy ? t.working : t.remove}</Button>}
      </div>
    </dialog>
  );
}

/** The preview: count and size, the files with why each goes, and how many a live chat keeps. */
export function PreviewBody({ p }: { p: CleanPreview }) {
  const t = SAY();
  return (
    <>
      <p>{previewText(p)}</p>
      {p.items.length > 0 && (
        <ul className="max-h-48 overflow-auto rounded-md border bg-muted/40 p-2 text-xs">
          {p.items.map((it) => <li key={it.sha}>{it.title ?? t.image} · {fmtBytes(it.bytes)} · {REASON_TEXT()[it.reason]}</li>)}
          {p.more && <li className="text-muted-foreground">{t.more(fmtInt(p.count - p.items.length))}</li>}
        </ul>
      )}
      {p.keptReferenced > 0 && <p className="text-muted-foreground">{t.kept(p.keptReferenced)}</p>}
      {p.heldByTrashedChats.files > 0 && <p className="text-muted-foreground">{heldText(p.heldByTrashedChats)}</p>}
    </>
  );
}
