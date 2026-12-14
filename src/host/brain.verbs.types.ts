import type { BrainHistoryLine, BrainView } from "../brain/brain.types.ts";

/** Project brain verbs (`host.brain.verbs.ts`); `HostVerbs` extends this, so they are in `HOST_VERBS` like the rest. */
export interface BrainVerbs {
  /** 404 for an invalid key; a project without a brain reads as empty sections. */
  "brain.get": { args: { key: string }; result: BrainView };
  /** Newest first; `limit` defaults to 50. */
  "brain.history": { args: { key: string; limit?: number }; result: { items: BrainHistoryLine[] } };
  /** Replaces every section, as the owner unless `by` names a manager. 412 stale etag, 400 over the caps. */
  "brain.put": { args: { key: string; sections: unknown; etag: string; by?: string }; result: BrainView };
  /**
   * Moves every note of worker worktree brain `from` into project `key`, keeping author, time, session and pin (new ids;
   * a near-repeat of a note already there is skipped). Two history lines; their `ts` undo each side.
   */
  "brain.merge": { args: { key: string; from: string; by?: string }; result: { moved: number; skipped: number; ts: { key: string | null; from: string | null } } };
  /** `pin`/`unpin`/`done` (open tasks only) take `id`; `undo` takes the history line's `ts`. 404 unknown id or ts, 409 nothing to undo. */
  "brain.item": { args: { key: string; id?: string; action: "pin" | "unpin" | "done" | "undo"; ts?: string; by?: string }; result: BrainView };
}
