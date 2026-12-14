import type { ArchivedItem, BrainHistoryLine, BrainListRow, BrainSearchHit, BrainSections, BrainView } from "../../brain/brain.types.ts";
import { withQuery } from "./api.client.ts";
import { call } from "./managers.client.ts";

const enc = encodeURIComponent;
const BRAIN = "/api/brain";

/** What POST /api/managers/:id/checkpoint answers: queued, or why nothing was queued. */
export interface CheckpointResult {
  queued: boolean;
  reason?: string;
}

/** The brain calls the page and the session rail use; tests pass a fake in place of the real one. */
export interface BrainApi {
  get: (key: string) => Promise<BrainView>;
  history: (key: string, limit?: number) => Promise<{ items: BrainHistoryLine[] }>;
  put: (key: string, sections: BrainSections, etag: string) => Promise<BrainView>;
  pin: (key: string, id: string, pinned: boolean) => Promise<unknown>;
  undo: (key: string, ts: string) => Promise<unknown>;
  checkpoint: (managerId: string) => Promise<CheckpointResult>;
}

export const listBrains = () => call<{ items: BrainListRow[] }>("GET", BRAIN);

/** The real calls. `put` answers 412 (a `ManagersApiError`) when the etag is stale. */
export const brainApi: BrainApi = {
  get: (key) => call<BrainView>("GET", `${BRAIN}/${enc(key)}`),
  history: (key, limit) => call("GET", withQuery(`${BRAIN}/${enc(key)}/history`, { limit })),
  put: (key, sections, etag) => call<BrainView>("PUT", `${BRAIN}/${enc(key)}`, { sections, etag }),
  pin: (key, id, pinned) => call("POST", `${BRAIN}/${enc(key)}/items/${enc(id)}`, { action: pinned ? "pin" : "unpin" }),
  undo: (key, ts) => call("POST", `${BRAIN}/${enc(key)}/undo`, { ts }),
  checkpoint: (managerId) => call<CheckpointResult>("POST", `/api/managers/${enc(managerId)}/checkpoint`, {}),
};

/** The Memory page's extra calls: archived notes, a search across every brain, marking a task done, merging a worktree. */
export const memoryApi = {
  /** The newest `limit` archived notes (the server's default without one); `total` counts them all. */
  archive: (key: string, limit?: number) => call<ArchivePage>("GET", withQuery(`${BRAIN}/${enc(key)}/archive`, { limit })),
  search: (q: string) => call<{ items: BrainSearchHit[] }>("GET", withQuery(`${BRAIN}/_search`, { q })),
  done: (key: string, id: string) => call<BrainView>("POST", `${BRAIN}/${enc(key)}/items/${enc(id)}`, { action: "done" }),
  /** Moves a worktree brain's notes into its project; `ts` names the history line of each side, for Undo. */
  merge: (key: string, from: string) => call<MergeResult>("POST", `${BRAIN}/${enc(key)}/merge`, { from }),
};
export interface ArchivePage { items: ArchivedItem[]; total: number; truncated: boolean }
export interface MergeResult {
  moved: number;
  skipped: number;
  ts: { key: string | null; from: string | null };
}
export type MemoryApi = typeof memoryApi;
