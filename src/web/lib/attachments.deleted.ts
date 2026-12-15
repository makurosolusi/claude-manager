// Images deleted or restored in this tab, by `uuid:idx`, so the image on screen switches at once: the browser keeps an image
// for a year, and the chat's refs only learn of a delete on the next history read.
import { useSyncExternalStore } from "react";
import type { AttachmentRef } from "../../attachments/attachments.types.ts";

/** A delete this tab made (its trash batch and when it is purged), or "restored" once Restore or Undo brought it back. */
export type DeletedMark = NonNullable<AttachmentRef["deleted"]> | "restored";

let marks: ReadonlyMap<string, DeletedMark> = new Map();
/** Moves on every delete, restore or undo in this tab: the Files card reads its list again, a failed thumbnail loads again. */
let version = 0;
const listeners = new Set<() => void>();

/** The store key of image `idx` of message (or tool call) `uuid`. */
export const imageKey = (uuid: string, idx: number): string => `${uuid}:${idx}`;

function update(fn: (m: Map<string, DeletedMark>) => void): void {
  const next = new Map(marks);
  fn(next);
  marks = next;
  imagesChanged();
}

/** Tells every image view that images came back or went (also a Restore of a deleted chat, which marks nothing here). */
export function imagesChanged(): void {
  version++;
  for (const l of listeners) l();
}

/** Marks images as deleted by trash batch `batch`, kept until `until` (ms since the epoch). */
export const markDeleted = (items: readonly { uuid: string; idx: number }[], batch: string, until: number): void =>
  update((m) => { for (const i of items) m.set(imageKey(i.uuid, i.idx), { batch, until }); });

const restoreWatchers = new Set<(batch: string) => void>();
/** Calls `fn` with each batch restored in this tab, by any path (Undo, a thumbnail's Restore); returns the unsubscribe. */
export function onBatchRestored(fn: (batch: string) => void): () => void {
  restoreWatchers.add(fn);
  return () => { restoreWatchers.delete(fn); };
}

/** Marks every image of trash batch `batch` as restored, those this tab deleted and those the chat showed as deleted (`keys`). */
export function markRestored(batch: string, keys: readonly string[] = []): void {
  update((m) => {
    for (const [k, v] of m) if (v !== "restored" && v.batch === batch) m.set(k, "restored");
    for (const k of keys) m.set(k, "restored");
  });
  for (const fn of restoreWatchers) fn(batch);
}

/** Test hook: forgets every mark. */
export const resetDeleted = (): void => update((m) => m.clear());

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const snapshot = () => marks;

const versionSnapshot = () => version;
/** A number that moves whenever images change in this tab. */
export const useImagesVersion = (): number => useSyncExternalStore(subscribe, versionSnapshot, versionSnapshot);

/** Every mark; re-renders when one changes. */
export const useDeletedMarks = (): ReadonlyMap<string, DeletedMark> => useSyncExternalStore(subscribe, snapshot, snapshot);

/** Whether an image shows as deleted: this tab's mark wins over the ref the server sent. */
export const deletedOf = (ref: AttachmentRef, mark: DeletedMark | undefined): AttachmentRef["deleted"] | null =>
  mark === "restored" ? null : mark ?? ref.deleted ?? null;
