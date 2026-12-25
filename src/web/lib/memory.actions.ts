import { useCallback, useEffect, useState } from "react";
import { BRAIN_SECTIONS, emptySections, type BrainSectionId } from "../../brain/brain.types.ts";
import { brainApi, memoryApi, type ArchivePage, type BrainApi, type MemoryApi, type MergeResult } from "@/lib/brain.client.ts";
import { saveEdit, type BrainEdit } from "@/lib/brain.model.ts";
import { useBrain } from "@/lib/brain.use.ts";
import { ARCHIVE_STEP, lineThatRemoved } from "@/lib/memory.model.ts";
import { words } from "../../lang/lang.ts";

export interface MemoryNotice {
  text: string;
  undo?: () => void;
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Undoes the history line that removed or finished `id`; every write goes through the brain API and its gates. */
async function undoRemoval(api: BrainApi, key: string, id: string): Promise<void> {
  const line = lineThatRemoved((await api.history(key, 10)).items, id);
  if (!line) throw new Error(`no history entry removed note ${id}`);
  await api.undo(key, line.ts);
}

/**
 * Empties a worktree brain and returns the `ts` of that exact delete: the history line that removed every one of its
 * notes, so Undo never reverts a newer change by someone else. Null when there was nothing to delete.
 */
export async function deleteWorktree(api: Pick<BrainApi, "get" | "put" | "history">, key: string): Promise<string | null> {
  const wt = await api.get(key);
  const ids = BRAIN_SECTIONS.flatMap((s) => wt.sections[s].map((i) => i.id));
  if (!ids.length) return null; // already empty: nothing written, nothing to undo
  await api.put(key, emptySections(), wt.etag);
  const line = (await api.history(key, 10)).items.find((l) => ids.every((id) => l.ops.some((op) => op.op === "remove" && op.id === id)));
  if (!line) throw new Error(`deleted the notes of ${key} but found no history line to undo it with`);
  return line.ts;
}

/** Undoes both sides of a merge: the worktree gets its notes back, the project loses the copies. */
export async function undoMerge(api: Pick<BrainApi, "undo">, parentKey: string, key: string, ts: MergeResult["ts"]): Promise<void> {
  if (ts.from) await api.undo(key, ts.from);
  if (ts.key) await api.undo(parentKey, ts.key);
}

const SAY = words(
  {
    moreArchive: (why: string) => `Couldn't load more archived notes: ${why}`, failed: (what: string, why: string) => `Couldn't ${what}: ${why}`, notLoaded: "Not loaded yet",
    note: "note", task: "task", undoOf: (what: string) => `undo the ${what}`, restored: (what: string) => `Restored the ${what}`, deleteNote: "delete the note", noteDeleted: "Note deleted",
    markDone: "mark the task done", taskDone: "Task done", pin: "pin the note", unpin: "unpin the note", merge: (name: string) => `merge ${name}`,
    merged: (n: number, name: string, skipped: number) => `Merged ${n} notes from ${name}${skipped ? ` (${skipped} already here, left out)` : ""}, with their authors and times`,
    undoMerge: "undo the merge", deleteNotes: (name: string) => `delete the notes of ${name}`, nothingLeft: (name: string) => `${name} has no notes left to delete`, deleted: (name: string) => `Deleted the notes of ${name}`, undoDelete: "undo the delete",
  },
  {
    moreArchive: (why) => `Tidak bisa memuat catatan arsip lainnya: ${why}`, failed: (what, why) => `Tidak bisa ${what}: ${why}`, notLoaded: "Belum dimuat",
    note: "catatan", task: "tugas", undoOf: (what) => `mengurungkan perubahan ${what}`, restored: (what) => `${what === "tugas" ? "Tugas" : "Catatan"} dikembalikan`, deleteNote: "menghapus catatan", noteDeleted: "Catatan dihapus",
    markDone: "menandai tugas selesai", taskDone: "Tugas selesai", pin: "menyematkan catatan", unpin: "melepas sematan catatan", merge: (name) => `menggabungkan ${name}`,
    merged: (n, name, skipped) => `${n} catatan dari ${name} digabungkan${skipped ? ` (${skipped} sudah ada, dilewati)` : ""}, beserta penulis dan waktunya`,
    undoMerge: "mengurungkan penggabungan", deleteNotes: (name) => `menghapus catatan ${name}`, nothingLeft: (name) => `${name} sudah tidak punya catatan untuk dihapus`, deleted: (name) => `Catatan ${name} dihapus`, undoDelete: "mengurungkan penghapusan",
  },
);

/** One project's brain on the Memory page, with its archive and every inline action (add, edit, done, pin, delete + undo). */
export function useMemoryDetail(key: string, api: BrainApi = brainApi, mem: MemoryApi = memoryApi, refresh = 0) {
  const { load, reload, set } = useBrain(key, api, refresh);
  const [archive, setArchive] = useState<ArchivePage | null>(null);
  const [notice, setNotice] = useState<MemoryNotice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  useEffect(() => {
    let alive = true;
    setArchive(null);
    mem.archive(key).then((r) => alive && setArchive(r), (e: unknown) => alive && console.warn(`archive of brain ${key} unavailable: ${msg(e)}`));
    return () => { alive = false; };
  }, [key, mem, refresh]);

  /** Show more of the archive: asks for one more page of notes, so none stay hidden behind the server's default cap. */
  const moreArchive = () => {
    const have = archive?.items.length ?? 0;
    mem.archive(key, have + ARCHIVE_STEP).then(setArchive, (e: unknown) => setError(SAY().moreArchive(msg(e))));
  };

  const run = useCallback(async (what: string, call: () => Promise<unknown>, done?: MemoryNotice) => {
    setError(null);
    try {
      await call();
      if (done) setNotice(done);
      reload();
    } catch (e) {
      setError(SAY().failed(what, msg(e)));
    }
  }, [reload]);

  const view = load.state === "ready" ? load.view : null;
  const edit = async (e: BrainEdit): Promise<string | null> => {
    if (!view) return SAY().notLoaded;
    const r = await saveEdit(api, view, e);
    if (r.ok) { set(r.view); setStale(false); reload(); return null; }
    if (r.stale) setStale(true);
    return r.error;
  };
  const undoOf = (id: string, what: string): MemoryNotice["undo"] => () => void run(SAY().undoOf(what), () => undoRemoval(api, key, id), { text: SAY().restored(what) });
  return {
    load, archive, moreArchive, notice, error, stale,
    closeNotice: () => setNotice(null),
    reload: () => { setStale(false); setError(null); reload(); },
    add: (section: BrainSectionId, text: string) => edit({ kind: "add", section, text }),
    save: (section: BrainSectionId, id: string, text: string) => edit({ kind: "update", section, id, text }),
    remove: async (section: BrainSectionId, id: string) => {
      const err = await edit({ kind: "remove", section, id });
      if (err) setError(SAY().failed(SAY().deleteNote, err));
      else setNotice({ text: SAY().noteDeleted, undo: undoOf(id, SAY().note) });
    },
    done: (id: string) => void run(SAY().markDone, () => mem.done(key, id), { text: SAY().taskDone, undo: undoOf(id, SAY().task) }),
    pin: (id: string, pinned: boolean) => void run(pinned ? SAY().pin : SAY().unpin, () => api.pin(key, id, pinned)),
    merge: (parentKey: string, wtKey: string, name: string, after: () => void) =>
      void run(SAY().merge(name), async () => {
        const r = await mem.merge(parentKey, wtKey);
        after();
        setNotice({ text: SAY().merged(r.moved, name, r.skipped ?? 0),
          undo: () => void run(SAY().undoMerge, async () => { await undoMerge(api, parentKey, wtKey, r.ts); after(); }) });
      }),
    dropWorktree: (wtKey: string, name: string, after: () => void) =>
      void run(SAY().deleteNotes(name), async () => {
        const ts = await deleteWorktree(api, wtKey);
        after();
        if (ts === null) return setNotice({ text: SAY().nothingLeft(name) });
        setNotice({ text: SAY().deleted(name), undo: () => void run(SAY().undoDelete, async () => { await api.undo(wtKey, ts); after(); }) });
      }),
  };
}
export type MemoryDetail = ReturnType<typeof useMemoryDetail>;
