import { useEffect, useSyncExternalStore } from "react";
import type { ChangeEntry } from "../../host/shadow.types.ts";
import type { SaveState } from "./workspace.autosave.ts";
import { groupByReply, listChanges, upsertEntry } from "./workspace.changes.ts";
import { useManagersSocket } from "./use.managers.ts";
import { words } from "../../lang/lang.ts";

// File badges shared by the tree, the tabs and the editor: save state per open file, and "Claude" for the files of the latest
// reply or worker entry (cleared when the file is opened). A small store because the three readers have no common parent
// that could carry it; it holds one project at a time (the panel shows one), and a different root resets it.

export type Badge = Exclude<SaveState, "saved"> | "claude";
/** Short label for a badge (the file row shows it as text next to a colour, never colour alone). */
const SAY = words(
  { conflict: "Conflict", error: "Not saved", saving: "Saving", unsaved: "Unsaved" },
  { conflict: "Konflik", error: "Belum tersimpan", saving: "Menyimpan", unsaved: "Belum disimpan" },
);
export const BADGE_LABEL: Readonly<Record<Badge, string>> = {
  get conflict() { return SAY().conflict; }, get error() { return SAY().error; }, get saving() { return SAY().saving; }, get unsaved() { return SAY().unsaved; }, claude: "Claude",
};
const ORDER: Badge[] = ["conflict", "error", "saving", "unsaved", "claude"];

let root = "";
let version = 0;
const saves = new Map<string, SaveState>();
const claude = new Map<string, string>();
const cleared = new Set<string>();
const listeners = new Set<() => void>();
const bump = () => { version++; for (const l of listeners) l(); };
/** Makes `r` the project the store holds (dropping the previous project's badges). Only the panel's own hooks call it, never an editor's cleanup. */
export function enterRoot(r: string): void {
  if (r === root) return;
  root = r;
  saves.clear(); claude.clear(); cleared.clear();
  bump();
}

/** Ignored when `r` is not the held project, so a closing editor of the old project cannot reset the store. */
export function publishSave(r: string, path: string, state: SaveState): void {
  if (r !== root) return;
  if (saves.get(path) === state || (state === "saved" && !saves.has(path))) return;
  const solved = saves.get(path) === "conflict";
  if (state === "saved") saves.delete(path); else saves.set(path, state);
  bump();
  if (solved) for (const l of [...solvedListeners]) l(path);
}

const solvedListeners = new Set<(path: string) => void>();
/** Listens for a file leaving its conflict (the owner chose a version); returns the stop function. */
export function onConflictSolved(cb: (path: string) => void): () => void {
  solvedListeners.add(cb);
  return () => void solvedListeners.delete(cb);
}

const diskListeners = new Set<(path: string, conflict: boolean) => void>();
/** An open file changed on disk: `conflict` when the owner's unsaved edits meet it, else the editor took the new text. */
export function noteDiskChange(r: string, path: string, conflict: boolean): void {
  if (r === root) for (const l of [...diskListeners]) l(path, conflict);
}
/** Listens for `noteDiskChange`; returns the stop function. */
export function onDiskChange(cb: (path: string, conflict: boolean) => void): () => void {
  diskListeners.add(cb);
  return () => void diskListeners.delete(cb);
}

/** The owner opened `path`: its "Claude" badge goes away until Claude changes it again. */
export function clearClaude(r: string, path: string): void {
  if (r !== root) return;
  const key = claude.get(path);
  if (key === undefined) return;
  cleared.add(`${key}\0${path}`);
  claude.delete(path);
  bump();
}

/** Marks the files of the newest turn or worker entry; entries the owner already opened files from stay clear. */
export function setClaudeFrom(r: string, entries: readonly ChangeEntry[]): void {
  if (r !== root) return;
  const latest = groupByReply(entries.filter((e) => e.kind === "turn" || e.kind === "worker"))[0];
  const next = new Map<string, string>();
  for (const e of latest?.entries ?? []) for (const f of e.files) if (!cleared.has(`${latest!.key}\0${f.path}`)) next.set(f.path, latest!.key);
  if (next.size === claude.size && [...next].every(([p, k]) => claude.get(p) === k)) return;
  claude.clear();
  for (const [p, k] of next) claude.set(p, k);
  bump();
}

/** The badge of one path, the most urgent first (a conflict hides "Claude"). */
export function badgeOf(path: string): Badge | null {
  const s = saves.get(path);
  const have = new Set<Badge>([...(s && s !== "saved" ? [s] : []), ...(claude.has(path) ? ["claude" as const] : [])]);
  return ORDER.find((b) => have.has(b)) ?? null;
}

/** Re-renders when any badge changes; returns the lookup. `r` (when given) makes a project switch drop the old project's badges, from an effect. */
export function useBadges(r?: string): (path: string) => Badge | null {
  // Not during render: a render may be thrown away, and a project switch must not be reset from the old project's cleanup.
  useEffect(() => { if (r !== undefined) enterRoot(r); }, [r]);
  useSyncExternalStore((cb) => { listeners.add(cb); return () => void listeners.delete(cb); }, () => version, () => version);
  return badgeOf;
}

/** Keeps the "Claude" marks of `r` in step with its Changes list (first page, then `changes` events). Mount it once per panel. */
export function useClaudeFeed(r: string): void {
  const socket = useManagersSocket();
  useEffect(() => {
    let alive = true;
    let entries: ChangeEntry[] = [];
    const apply = () => { if (alive) setClaudeFrom(r, entries); };
    listChanges(r).then((l) => { if (l.available) { entries = l.entries; apply(); } }, () => { /* no history (host off): no marks, the editor works the same */ });
    const off = socket.on("ev", (f: { ev?: { type?: string; entry?: ChangeEntry } }) => {
      const e = f.ev?.type === "changes" ? f.ev.entry : undefined;
      if (e) { entries = upsertEntry(entries, e); apply(); }
    });
    return () => { alive = false; off(); };
  }, [socket, r]);
}
