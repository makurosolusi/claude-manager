// Client of /api/storage: what chat images take on this computer, deleting and restoring single images, and the clean-up.
import type { CleanPreview, CleanResult, DeleteResult, Page, StorageGroup, StorageItem } from "../../attachments/storage.types.ts";
import { getJson } from "./api.client.ts";
import { sendJson } from "./api.write.ts";
import { plural } from "./format.ts";
import { fmtBytes } from "./machine.ts";

export const STORAGE_API = "/api/storage";
/** Most images one Delete takes (the route refuses more). */
export const DELETE_MAX = 100;
/** Days a deleted image can be restored (the server's TRASH_KEEP_DAYS). */
export const DELETED_KEEP_DAYS = 30;
const MS_PER_DAY = 86_400_000;
/** Storage writes ignore If-Match; the shared sender wants some value. */
const ANY = "*";

/** One image of a message or tool result, as Delete names it. */
export interface ImageId { uuid: string; idx: number }

export const storageGroups = (q: { by: "project" | "chat"; project?: string; cursor?: string | null; limit?: number }): Promise<Page<StorageGroup>> =>
  getJson(`${STORAGE_API}/groups`, { by: q.by, project: q.project, cursor: q.cursor ?? undefined, limit: q.limit });
export const storageItems = (q: { chat?: string; project?: string; cursor?: string | null; limit?: number }): Promise<Page<StorageItem>> =>
  getJson(`${STORAGE_API}/items`, { chat: q.chat, project: q.project, cursor: q.cursor ?? undefined, limit: q.limit });
export const cleanPreview = (olderThanDays: number, scope: "all" | "trash"): Promise<CleanPreview> => getJson(`${STORAGE_API}/clean`, { olderThanDays, scope });
export const runClean = (olderThanDays: number, scope: "all" | "trash"): Promise<CleanResult> =>
  sendJson("POST", `${STORAGE_API}/clean`, { olderThanDays, scope, confirm: true }, ANY);
/** Deletes images (to the trash for DELETED_KEEP_DAYS); `dryRun` answers what it would do without doing it. */
export const deleteImages = (items: readonly ImageId[], dryRun = false): Promise<DeleteResult> =>
  sendJson("POST", `${STORAGE_API}/delete`, { items: items.map(({ uuid, idx }) => ({ uuid, idx })), ...(dryRun ? { dryRun: true } : {}) }, ANY);
/** Brings back the images of one Delete. */
export const restoreImages = (batch: string): Promise<unknown> => sendJson("POST", `${STORAGE_API}/restore`, { batch }, ANY);

/** When images deleted at `now` are gone for good. */
export const deletedUntil = (now: number): number => now + DELETED_KEEP_DAYS * MS_PER_DAY;

/** The delete confirm: what happens, then the other chats it also leaves and the space it frees, when they apply. */
export function deleteConfirmText(r: Pick<DeleteResult, "freesBytes" | "otherChats">): string {
  const parts = [`Leaves Files and shows as deleted in its message. Undo or Restore for ${DELETED_KEEP_DAYS} days. Claude Code's transcript keeps its own copy.`];
  if (r.otherChats > 0) parts.push(`Also shown in ${plural(r.otherChats, "other chat")}; it goes from there too.`);
  if (r.freesBytes > 0) parts.push(`Frees ${fmtBytes(r.freesBytes)} after ${DELETED_KEEP_DAYS} days.`);
  return parts.join(" ");
}

/** The clean's answer in one line. */
export const cleanResultText = (r: CleanResult): string =>
  `Deleted ${plural(r.removed.files, "image")}, freed ${fmtBytes(r.removed.bytes)}.${r.keptReferenced > 0 ? ` Kept ${r.keptReferenced} that a chat still shows.` : ""}`;
