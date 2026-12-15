// Types and constants of the chat-image storage API, shared by the host, the server and the Machine page (no node imports).

/** Days an image stays on disk after no chat names it before the host removes it. */
export const ORPHAN_KEEP_DAYS = 7;
/** How often the host runs its storage tick (6 h). */
export const STORAGE_TICK_MS = 6 * 60 * 60 * 1000;
/** Longest edge of a thumbnail, in pixels. */
export const THUMB_EDGE_PX = 256;

/** A count of files and their size on disk. */
export interface FileTotals { files: number; bytes: number }

/** `GET /api/storage`: what chat images take on this computer. */
export interface StorageSummary {
  live: FileTotals;
  trash: FileTotals & { batches: number };
  /** Of the trash: images only trashed chats hold. Freed when those chats are purged (after 30 days or from the chat trash), never by a storage clean. */
  heldByTrashedChats: FileTotals;
  orphans: FileTotals;
  unreferenced: FileTotals;
  thumbs: FileTotals;
  disk: FileTotals;
  trashKeepDays: 30;
  orphanKeepDays: 7;
}

/** One page of a list; `next` is the cursor for the following page, null on the last. */
export interface Page<T> { items: T[]; next: string | null }

/** A project or a chat with the stored images it shows. */
export interface StorageGroup {
  key: string;
  kind: "project" | "chat";
  /** Project folder; null when it is unknown. */
  root: string | null;
  title: string;
  managerId?: string;
  files: number;
  bytes: number;
  /** Newest image, ms since the epoch. */
  lastAt: number;
}

/** One stored image file with the message that shows it (null when no chat does). */
export interface StorageItem {
  sha: string;
  bytes: number;
  mime: string;
  name?: string;
  at: number;
  /** How many messages show this file. */
  refCount: number;
  ref: { managerId: string; uuid: string; kind: "user" | "tool"; root: string; title: string } | null;
}

/** Why a file is on the clean list. */
export type CleanReason = "deleted" | "orphan" | "unreferenced";

/** One file the clean would remove. */
export interface CleanEntry { sha: string; bytes: number; reason: CleanReason; since: number; title?: string }

/** `GET /api/storage/clean`: what a clean would remove (the list is capped at 100). */
export interface CleanPreview {
  olderThanDays: number;
  scope: "all" | "trash";
  count: number;
  bytes: number;
  items: CleanEntry[];
  more: boolean;
  keptReferenced: number;
  /** Images trashed chats hold: never removed by a clean, freed when those chats are purged. */
  heldByTrashedChats: FileTotals;
}

/** `POST /api/storage/clean`: what the clean removed. */
export interface CleanResult { removed: FileTotals; keptReferenced: number }

/** `POST /api/storage/delete`: the trash batch that can undo it (null for a dry run or nothing deleted), and the cost. */
export interface DeleteResult { batch: string | null; deleted: number; freesBytes: number; otherChats: number }
