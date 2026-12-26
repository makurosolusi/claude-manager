import { useCallback, useEffect, useState } from "react";
import type { MemoryItem } from "../../brain/brain.memory.types.ts";
import { globalBrainApi, type GlobalBrainApi, type GlobalView } from "@/lib/brain.global.client.ts";
import { useHeld } from "@/lib/held.use.ts";

/** "Saved · Undo" after a write; `undo` reverses it (absent when it can't be undone). */
export interface SavedNotice {
  text: string;
  undo?: () => Promise<unknown>;
}

export interface GlobalNotesState {
  view: GlobalView | null;
  /** `view` is from an earlier visit and was not read on this one yet: shown, not changed. */
  stale?: boolean;
  error: string | null;
  /** Reads the notes again; there while the last read failed. */
  retry?: () => void;
  notice: SavedNotice | null;
  closeNotice: () => void;
  add: (text: string) => Promise<string | null>;
  edit: (item: MemoryItem, text: string) => Promise<string | null>;
  remove: (item: MemoryItem) => void;
  pin: (item: MemoryItem, pinned: boolean) => void;
  move: (item: MemoryItem) => void;
  decide: (item: MemoryItem, promote: boolean) => void;
  /** The owner vouches for a legacy note. */
  confirm: (item: MemoryItem) => void;
  undo: () => void;
}

/** Global notes for the Brain page's Global tab; every write reloads and offers Undo for 8 s (the notice bar's timer). */
export function useGlobalNotes(brainKey: string | null, api: GlobalBrainApi = globalBrainApi, onProjectChange?: () => void): GlobalNotesState {
  // The start-of-session line of the answer belongs to one project.
  const name = brainKey === null ? "page:brain.global" : `page:brain.global?key=${encodeURIComponent(brainKey)}`;
  const { data: view = null, hold } = useHeld<GlobalView>(name);
  /** The name read on this visit. */
  const [read, setRead] = useState<string | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<SavedNotice | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    api.get(brainKey ?? undefined).then((v) => {
      if (!alive) return;
      hold(v);
      setRead(name);
      setUnread(null);
    }, (e: unknown) => alive && setUnread(`Couldn't load global notes. ${(e as Error).message}`));
    return () => { alive = false; };
  }, [api, brainKey, name, hold, tick]);
  const reload = useCallback(() => setTick((n) => n + 1), []);

  /** Runs a write; returns an error message or null, and on success shows `text` with its undo. */
  const run = async (call: () => Promise<unknown>, text: string, undo?: (out: unknown) => () => Promise<unknown>): Promise<string | null> => {
    setError(null);
    try {
      const out = await call();
      setNotice({ text, ...(undo ? { undo: undo(out) } : {}) });
      reload();
      return null;
    } catch (e) {
      const msg = `Couldn't save. ${(e as Error).message}`;
      setError(msg);
      return msg;
    }
  };
  const res = <T,>(out: unknown) => (out as { result: T }).result;

  return {
    view, stale: !!view && read !== name, error: error ?? unread, ...(unread ? { retry: reload } : {}), notice, closeNotice: () => setNotice(null),
    add: (text) => run(() => api.add(text), "Saved", (out) => {
      const r = res<{ item: MemoryItem; merged: boolean }>(out);
      return () => (r.merged ? Promise.resolve() : api.item(r.item.id, "remove"));
    }),
    edit: (item, text) => run(() => api.item(item.id, "edit", text), "Saved", () => () => api.item(item.id, "edit", item.text)),
    remove: (item) => void run(() => api.item(item.id, "remove"), "Removed", () => () => api.add(item.text, item.pinned)),
    pin: (item, pinned) => void run(() => api.item(item.id, pinned ? "pin" : "unpin"), pinned ? "Pinned" : "Unpinned", () => () => api.item(item.id, pinned ? "unpin" : "pin")),
    move: (item) => brainKey === null ? undefined : void run(async () => { const r = await api.move("global", item.id, brainKey); onProjectChange?.(); return r; }, "Moved to this project", (out) => async () => {
      await api.move("project", res<MemoryItem>(out).id, brainKey);
      onProjectChange?.();
    }),
    decide: (item, promote) => void run(() => api.candidate(item.id, promote ? "promote" : "dismiss"), promote ? "Promoted to all projects" : "Dismissed", promote ? (out) => () => {
      const made = res<{ item: MemoryItem | null }>(out).item;
      return made ? api.item(made.id, "remove") : Promise.resolve();
    } : undefined),
    confirm: (item) => void run(() => api.item(item.id, "confirm"), "Confirmed"), // no undo: a confirmation only adds the owner's approval
    undo: () => {
      const u = notice?.undo;
      setNotice(null);
      if (u) void run(u, "Undone");
    },
  };
}
