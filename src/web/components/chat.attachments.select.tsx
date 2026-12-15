import { useState } from "react";
import type { AttachmentItem } from "../../attachments/attachments.types.ts";
import { imageKey } from "@/lib/attachments.deleted.ts";
import { DELETE_MAX } from "@/lib/storage.client.ts";

// Select mode of the Files card: which loaded images are picked for one Delete (at most DELETE_MAX).

/** A Files card item; `idx` is its place in the message, which Delete needs (an item without it cannot be deleted). */
export type ListedImage = AttachmentItem & { idx?: number };
export type DeletableImage = AttachmentItem & { idx: number };

export const canDelete = (it: ListedImage): it is DeletableImage => typeof it.idx === "number";
export const itemKey = (it: DeletableImage): string => imageKey(it.uuid, it.idx);

/** `picked` with `key` flipped; a new pick past DELETE_MAX is refused. */
export function togglePick(picked: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(picked);
  if (next.has(key)) next.delete(key);
  else if (next.size < DELETE_MAX) next.add(key);
  return next;
}

/** Select all loaded: the first DELETE_MAX images that can be deleted. */
export const pickAll = (items: readonly ListedImage[]): Set<string> => new Set(items.filter(canDelete).slice(0, DELETE_MAX).map(itemKey));

/** The picked images, in list order. */
export const pickedItems = (items: readonly ListedImage[], picked: ReadonlySet<string>): DeletableImage[] => items.filter(canDelete).filter((it) => picked.has(itemKey(it)));

/** Select mode and the picks. */
export function useImageSelection() {
  const [on, setOn] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  return {
    on, picked,
    start: () => setOn(true),
    stop: () => { setOn(false); setPicked(new Set()); },
    toggle: (key: string) => setPicked((p) => togglePick(p, key)),
    all: (items: readonly ListedImage[]) => setPicked(pickAll(items)),
  };
}

const BTN = "h-8 rounded-md border px-2 text-xs hover:bg-accent disabled:opacity-60 max-sm:h-11";

interface BarProps { on: boolean; count: number; busy: boolean; onStart: () => void; onAll: () => void; onDelete: () => void; onCancel: () => void }

/** Above the list: Select; in select mode Select all loaded, Delete N and Cancel. Only rendered when the page can write. */
export function SelectBar({ on, count, busy, onStart, onAll, onDelete, onCancel }: BarProps) {
  if (!on) return <div className="flex justify-end"><button type="button" onClick={onStart} className={BTN}>Select</button></div>;
  return (
    <div role="toolbar" aria-label="Selected images" className="flex flex-wrap items-center gap-2">
      <button type="button" onClick={onAll} disabled={busy} className={BTN}>Select all loaded</button>
      <button type="button" onClick={onDelete} disabled={busy || count === 0} className={`${BTN} text-tone-danger-fg`}>Delete {count}</button>
      <button type="button" onClick={onCancel} disabled={busy} className={BTN}>Cancel</button>
      {count >= DELETE_MAX && <span className="text-xs text-muted-foreground">At most {DELETE_MAX} at a time.</span>}
    </div>
  );
}

/** The checkbox of one image in select mode. */
export const PickBox = ({ label, checked, onToggle }: { label: string; checked: boolean; onToggle: () => void }) => (
  <input type="checkbox" checked={checked} onChange={onToggle} aria-label={`Select ${label}`} className="size-4 max-sm:size-5" />
);
