import { useCallback, useEffect, useState } from "react";
import { BRAIN_SECTIONS, emptySections, type ArchivedItem, type BrainSectionId, type BrainSections } from "../../brain/brain.types.ts";
import { brainApi, memoryApi, type BrainApi, type MemoryApi } from "@/lib/brain.client.ts";
import { saveEdit, type BrainEdit } from "@/lib/brain.model.ts";
import { useBrain } from "@/lib/brain.use.ts";
import { lineThatRemoved } from "@/lib/memory.model.ts";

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
 * Folds a worktree brain into its project: every note is added to the project (repeats merge, overflow goes to the
 * archive), then the worktree brain is emptied. Two writes, add first, so a failure between them only duplicates.
 */
export async function mergeWorktree(api: Pick<BrainApi, "get" | "put">, parentKey: string, key: string): Promise<number> {
  const [parent, wt] = await Promise.all([api.get(parentKey), api.get(key)]);
  const sections = Object.fromEntries(BRAIN_SECTIONS.map((s) => [s, [...parent.sections[s], ...wt.sections[s].map((i) => ({ text: i.text }))]])) as unknown as BrainSections;
  await api.put(parentKey, sections, parent.etag);
  await api.put(key, emptySections(), wt.etag);
  return BRAIN_SECTIONS.reduce((n, s) => n + wt.sections[s].length, 0);
}

/** One project's brain on the Memory page, with its archive and every inline action (add, edit, done, pin, delete + undo). */
export function useMemoryDetail(key: string, api: BrainApi = brainApi, mem: MemoryApi = memoryApi, refresh = 0) {
  const { load, reload, set } = useBrain(key, api, refresh);
  const [archive, setArchive] = useState<ArchivedItem[] | null>(null);
  const [notice, setNotice] = useState<MemoryNotice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  useEffect(() => {
    let alive = true;
    setArchive(null);
    mem.archive(key).then((r) => alive && setArchive(r.items), (e: unknown) => alive && console.warn(`archive of brain ${key} unavailable: ${msg(e)}`));
    return () => { alive = false; };
  }, [key, mem, refresh]);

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
    load, archive, notice, error, stale,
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
      void run(`merge ${name}`, async () => { const n = await mergeWorktree(api, parentKey, wtKey); setNotice({ text: `Merged ${n} notes from ${name}` }); after(); }),
    dropWorktree: (wtKey: string, name: string, after: () => void) =>
      void run(`delete the notes of ${name}`, async () => {
        const wt = await api.get(wtKey);
        await api.put(wtKey, emptySections(), wt.etag);
        after();
        const undo = async () => {
          const [line] = (await api.history(wtKey, 1)).items;
          if (!line) throw new Error(`brain ${wtKey} has no history to undo`);
          await api.undo(wtKey, line.ts);
          after();
        };
        setNotice({ text: `Deleted the notes of ${name}`, undo: () => void run("undo the delete", undo) });
      }),
  };
}
export type MemoryDetail = ReturnType<typeof useMemoryDetail>;
