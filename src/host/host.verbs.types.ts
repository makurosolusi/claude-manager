import type { ChangeDiff, ChangeEntry, ChangesList, UndoResult } from "./shadow.types.ts";

/**
 * Workspace phase 2 verbs (Undo history). `cwd` is the real project root; it is checked like a manager start, and home and `/` are refused.
 * `HostVerbs` extends this, so the verbs are in `HOST_VERBS` and `HostArgs`/`HostResult` like the rest.
 */
export interface ChangesVerbs {
  /** Newest first; `limit` 1-200 (default 50), `before` = the `at` of the last entry seen. 400 bad args. */
  "changes.list": { args: { cwd: string; limit?: number; before?: string }; result: ChangesList };
  /** Each text is capped at 2 MB (else `tooLarge`). 404 unknown entry or path, 409 `code: "open"` while the entry is still open. */
  "changes.diff": { args: { cwd: string; entryId: string; path: string }; result: ChangeDiff };
  /** Any conflict without `force` writes nothing (`entry: null`). 404; 409 `code` `open`, `untracked` or `git-missing`. */
  "changes.undo": { args: { cwd: string; entryId: string; path?: string; force?: boolean; by: string }; result: UndoResult };
  /** Best-effort snapshot bracket around a write; `entry` is set on `after`. `tracked: false` when snapshots are unavailable. 400 bad args. */
  "changes.mark": { args: { cwd: string; id: string; phase: "before" | "after"; label?: string }; result: { tracked: boolean; entry?: ChangeEntry } };
}

/** An owner message held while a turn runs; it reaches the child when the turn ends (or first, when sent with `now`). */
export interface QueuedTurn { uuid: string; text: string; by: string; at: string; imageIds?: string[] }

/** The queue verb: `edit` replaces a held message's text, `cancel` drops it. 409 once it was delivered. */
export interface QueueVerbs {
  queue: { args: { managerId: string; uuid: string; op: "edit" | "cancel"; text?: string }; result: { queue: QueuedTurn[] } };
}
