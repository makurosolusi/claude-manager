import { useCallback, useEffect, useState } from "react";
import { BRAIN_SECTIONS, emptySections, type BrainSectionId } from "../../brain/brain.types.ts";
import { brainApi, memoryApi, type ArchivePage, type BrainApi, type MemoryApi, type MergeResult } from "@/lib/brain.client.ts";
import { saveEdit, type BrainEdit } from "@/lib/brain.model.ts";
import { useBrain } from "@/lib/brain.use.ts";
import { ARCHIVE_STEP, lineThatRemoved } from "@/lib/memory.model.ts";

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
    mem.archive(key, have + ARCHIVE_STEP).then(setArchive, (e: unknown) => setError(`Couldn't load more archived notes: ${msg(e)}`));
  };

  const run = useCallback(async (what: string, call: () => Promise<unknown>, done?: MemoryNotice) => {
    setError(null);
    try {
      await call();
      if (done) setNotice(done);
      reload();
    } catch (e) {
      setError(`Couldn't ${what}: ${msg(e)}`);
    }
  }, [reload]);

  const view = load.state === "ready" ? load.view : null;
  const edit = async (e: BrainEdit): Promise<string | null> => {
    if (!view) return "Not loaded yet";
    const r = await saveEdit(api, view, e);
    if (r.ok) { set(r.view); setStale(false); reload(); return null; }
    if (r.stale) setStale(true);
    return r.error;
  };
  const undoOf = (id: string, what: string): MemoryNotice["undo"] => () => void run(`undo the ${what}`, () => undoRemoval(api, key, id), { text: `Restored the ${what}` });
  return {
    load, archive, moreArchive, notice, error, stale,
    closeNotice: () => setNotice(null),
    reload: () => { setStale(false); setError(null); reload(); },
    add: (section: BrainSectionId, text: string) => edit({ kind: "add", section, text }),
    save: (section: BrainSectionId, id: string, text: string) => edit({ kind: "update", section, id, text }),
    remove: async (section: BrainSectionId, id: string) => {
      const err = await edit({ kind: "remove", section, id });
      if (err) setError(`Couldn't delete the note: ${err}`);
      else setNotice({ text: "Note deleted", undo: undoOf(id, "note") });
    },
    done: (id: string) => void run("mark the task done", () => mem.done(key, id), { text: "Task done", undo: undoOf(id, "task") }),
    pin: (id: string, pinned: boolean) => void run(pinned ? "pin the note" : "unpin the note", () => api.pin(key, id, pinned)),
    merge: (parentKey: string, wtKey: string, name: string, after: () => void) =>
      void run(`merge ${name}`, async () => {
        const r = await mem.merge(parentKey, wtKey);
        after();
        const skipped = r.skipped ? ` (${r.skipped} already here, left out)` : "";
        setNotice({ text: `Merged ${r.moved} notes from ${name}${skipped}, with their authors and times`,
          undo: () => void run("undo the merge", async () => { await undoMerge(api, parentKey, wtKey, r.ts); after(); }) });
      }),
    dropWorktree: (wtKey: string, name: string, after: () => void) =>
      void run(`delete the notes of ${name}`, async () => {
        const ts = await deleteWorktree(api, wtKey);
        after();
        if (ts === null) return setNotice({ text: `${name} has no notes left to delete` });
        setNotice({ text: `Deleted the notes of ${name}`, undo: () => void run("undo the delete", async () => { await api.undo(wtKey, ts); after(); }) });
      }),
  };
}
export type MemoryDetail = ReturnType<typeof useMemoryDetail>;
