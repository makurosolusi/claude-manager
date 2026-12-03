/** Workspace phase 2 shared shapes: the Undo history (shadow git). Types only; the host, server and web import them. */
export type ChangeKind = "turn" | "worker" | "manual" | "undo";
export interface ChangedFile { path: string; status: "added" | "modified" | "deleted"; added: number; removed: number; binary: boolean }
export interface ChangeEntry {
  /** Turn: the user message uuid; worker: `task:<taskId>`; manual/undo: a uuid. */
  id: string;
  kind: ChangeKind;
  managerId: string | null;
  turnId: string | null;
  undoOf?: string;
  /** Who asked for an undo: "loopback" for this machine, else the paired device id. */
  by?: string;
  label?: string;
  /** ISO time of the after-snapshot. */
  at: string;
  state: "open" | "done" | "untracked";
  files: ChangedFile[];
  added: number;
  removed: number;
}
export type ChangesList = { available: true; entries: ChangeEntry[]; next: string | null } | { available: false; reason: "git-missing"; guidance: string };
export interface ChangeDiff { path: string; status: ChangedFile["status"]; before: string | null; after: string | null; binary: boolean; tooLarge: boolean }
export interface UndoResult { undone: string[]; conflicts: string[]; entry: ChangeEntry | null }
