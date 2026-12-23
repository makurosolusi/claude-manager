import { useState } from "react";
import type { AttachmentItem } from "../../attachments/attachments.types.ts";
import { words } from "../../lang/lang.ts";
import { fmtInt } from "@/lib/format.ts";
import { imageKey } from "@/lib/attachments.deleted.ts";
import { DELETE_MAX } from "@/lib/storage.client.ts";

// Select mode of the Files card: which loaded images are picked for one Delete (at most DELETE_MAX).

/** The store key of a Files card item: its message and its place in it, which Delete names. */
export const itemKey = (it: AttachmentItem): string => imageKey(it.uuid, it.idx);

/** `picked` with `key` flipped; a new pick past DELETE_MAX is refused. */
export function togglePick(picked: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(picked);
  if (next.has(key)) next.delete(key);
  else if (next.size < DELETE_MAX) next.add(key);
  return next;
}

/** Select all loaded: the first DELETE_MAX images. */
export const pickAll = (items: readonly AttachmentItem[]): Set<string> => new Set(items.slice(0, DELETE_MAX).map(itemKey));

/** The picked images, in list order. */
export const pickedItems = (items: readonly AttachmentItem[], picked: ReadonlySet<string>): AttachmentItem[] => items.filter((it) => picked.has(itemKey(it)));

/** Select mode and the picks. */
export function useImageSelection() {
  const [on, setOn] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  return {
    on, picked,
    start: () => setOn(true),
    stop: () => { setOn(false); setPicked(new Set()); },
    toggle: (key: string) => setPicked((p) => togglePick(p, key)),
    all: (items: readonly AttachmentItem[]) => setPicked(pickAll(items)),
  };
}

const SAY = words(
  { select: "Select", region: "Selected images", all: "Select all loaded", del: (n: number) => `Delete ${n}`, cancel: "Cancel", most: (n: number) => `At most ${n} at a time.`, pick: (label: string) => `Select ${label}` },
  { select: "Pilih", region: "Gambar terpilih", all: "Pilih semua yang dimuat", del: (n) => `Hapus ${fmtInt(n)}`, cancel: "Tidak jadi", most: (n) => `Paling banyak ${fmtInt(n)} sekaligus.`, pick: (label) => `Pilih ${label}` },
);

const BTN ="h-8 rounded-md border px-2 text-xs hover:bg-accent disabled:opacity-60 max-sm:h-11";

interface BarProps { on: boolean; count: number; busy: boolean; onStart: () => void; onAll: () => void; onDelete: () => void; onCancel: () => void }

/** Above the list: Select; in select mode Select all loaded, Delete N and Cancel. Only rendered when the page can write. */
export function SelectBar({ on, count, busy, onStart, onAll, onDelete, onCancel }: BarProps) {
  const t = SAY();
  if (!on) return <div className="flex justify-end"><button type="button" onClick={onStart} className={BTN}>{t.select}</button></div>;
  return (
    <div role="toolbar" aria-label={t.region} className="flex flex-wrap items-center gap-2">
      <button type="button" onClick={onAll} disabled={busy} className={BTN}>{t.all}</button>
      <button type="button" onClick={onDelete} disabled={busy || count === 0} className={`${BTN} text-tone-danger-fg`}>{t.del(count)}</button>
      <button type="button" onClick={onCancel} disabled={busy} className={BTN}>{t.cancel}</button>
      {count >= DELETE_MAX && <span className="text-xs text-muted-foreground">{t.most(DELETE_MAX)}</span>}
    </div>
  );
}

/** The checkbox of one image in select mode. */
export const PickBox = ({ label, checked, onToggle }: { label: string; checked: boolean; onToggle: () => void }) => (
  <input type="checkbox" checked={checked} onChange={onToggle} aria-label={SAY().pick(label)}className="size-4 max-sm:size-5" />
);
