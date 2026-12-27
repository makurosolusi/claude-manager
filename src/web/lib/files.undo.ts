// Undo of a delete in the Files tab: Claude's Undo history (Changes) puts a file back as it was; what that history does not hold (a file
// Git ignores, a checkout inside the project, the background service off) comes back from the copy the page took before deleting it.
import { words } from "../../lang/lang.ts";
import { getSession, loadSession } from "./api.write.ts";
import { fmtInt } from "./format.ts";
import { FILE_MAX_BYTES, uploadFile } from "./workspace.attach.ts";
import { listChanges, undoChange } from "./workspace.changes.ts";
import { fetchRaw, fileOp, parentOf, type TreeItem } from "./workspace.files.ts";

/** The calls used here (tests pass their own). */
export interface UndoIo {
  read: (root: string, path: string) => Promise<Blob>;
  list: typeof listChanges;
  undo: typeof undoChange;
  write: (root: string, item: TreeItem, copy: Blob, onWaiting?: (waiting: boolean) => void) => Promise<unknown>;
}

async function writeBack(root: string, item: TreeItem, copy: Blob, onWaiting?: (waiting: boolean) => void): Promise<unknown> {
  if (copy.size === 0) return fileOp(root, { op: "create", path: item.path, text: "" });
  const token = (getSession() ?? (await loadSession())).token ?? "";
  return uploadFile(new File([copy], item.name, { type: copy.type }), { rootId: root, dir: parentOf(item.path) }, token, () => undefined, { onWaiting });
}
const real: UndoIo = { read: fetchRaw, list: listChanges, undo: undoChange, write: writeBack };

/** What was in a deleted file, by its path. */
export type Copies = ReadonlyMap<string, Blob>;

/** A copy of every item, or null when one of them cannot be promised back: a folder, too much to hold, or a file that cannot be read. Then the owner is asked first. */
export async function keepCopies(root: string, items: readonly TreeItem[], io: Pick<UndoIo, "read"> = real): Promise<Copies | null> {
  if (items.some((i) => i.kind !== "file" || i.size === null) || items.reduce((n, i) => n + (i.size ?? 0), 0) > FILE_MAX_BYTES) return null;
  try {
    return new Map(await Promise.all(items.map(async (i) => [i.path, await io.read(root, i.path)] as const)));
  } catch {
    return null; // not readable, so not restorable: the delete asks first, and its own call says what is wrong
  }
}

/** Puts one deleted file back. `onWaiting` is true while the connection is lost and the copy waits for it. */
export async function bringBack(root: string, item: TreeItem, copies: Copies, io: UndoIo = real, onWaiting?: (waiting: boolean) => void): Promise<void> {
  const deleted = (path: string) => (f: { path: string; status: string }) => f.path === path && f.status === "deleted";
  const list = await io.list(root).catch(() => null); // the service is off: the copy does it
  const entry = list?.available ? list.entries.find((e) => e.state === "done" && e.files.some(deleted(item.path))) : undefined;
  if (entry) {
    const r = await io.undo(root, { entryId: entry.id, path: item.path }).catch(() => null);
    if (r?.undone.includes(item.path)) return;
  }
  const copy = copies.get(item.path);
  if (!copy) throw new Error(`${item.name} could not be brought back`);
  await io.write(root, item, copy, onWaiting);
}

const SAY = words(
  { one: (name: string) => `${name} deleted`, many: (n: number) => `${n} items deleted`, waiting: (name: string) => `Connection lost. ${name} will be put back when it returns.` },
  { one: (name) => `${name} dihapus`, many: (n) => `${fmtInt(n)} item dihapus`, waiting: (name) => `Koneksi putus. ${name} dikembalikan begitu koneksi kembali.` },
);

/** The tree's note after the put-back of `name` starts or stops waiting; a note that came up meanwhile stays. */
export function waitingNote(note: string | null, name: string, waiting: boolean): string | null {
  const text = SAY().waiting(name);
  if (waiting) return text;
  return note === text ? null : note;
}

/** "notes.md deleted", "3 items deleted". */
export const deletedText = (items: readonly Pick<TreeItem, "name">[]): string => (items.length === 1 ? SAY().one(items[0]!.name) : SAY().many(items.length));
