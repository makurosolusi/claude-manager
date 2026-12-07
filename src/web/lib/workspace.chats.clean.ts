import { forget } from "./managers.client.ts";
import { apiJson } from "./workspace.files.ts";
import { stopThen, type ChatPick } from "./workspace.recents.ts";
import type { ManagerRow } from "../../server/managers.types.ts";

// Client of /api/workspace/chats/*: Delete (to the trash, with Undo), the clean-up of old chats, and why a chat cannot be deleted.

const BASE = "/api/workspace/chats";
/** Where deleted chats are kept (shown with ~; the app dir can be moved with CLAUDE_MANAGER_HOME). */
export const TRASH_DISPLAY = "~/.claude-manager/trash/chats";
/** The tail of every delete confirm: the files are kept, and Undo is only offered right after. */
export const KEPT_NOTE = `The conversation files are kept in claude-manager's trash (${TRASH_DISPLAY}), not erased. Undo works only right after; there is no Trash view yet.`;
/** The idle windows the Clean up dialog offers (the server previews the same two). */
export const CLEANUP_DAYS = [7, 30] as const;

export interface TrashAnswer { batch: string; trashed: string[]; skipped: { id: string; reason: string }[]; /** More archived chats than one call takes. */ more: boolean }
export interface CleanupPreview { stale: Record<string, number>; archived: number }

/** Why a chat cannot be deleted right now, or null. A working chat (or one with running workers) and one waiting for the owner are refused. */
export function deleteBlock(c: { status: ManagerRow["status"] }): string | null {
  if (c.status === "working" || c.status === "starting") return "It is working, or its workers are still running. Stop it first.";
  if (c.status === "needs_you") return "It is waiting for you. Answer or stop it first.";
  return null;
}

/** Deletes chats: the server's checks run first (a refusal stops nothing), open chats are stopped, then the transcripts move to the trash (the answer's `batch` is the Undo). */
export async function deleteChats(picks: readonly ChatPick[], d: { forget: (id: string) => Promise<unknown>; trash: (ids: string[]) => Promise<TrashAnswer>; check: (ids: string[]) => Promise<unknown> } = { forget, trash: trashChats, check: checkTrash }): Promise<TrashAnswer> {
  const ids = picks.flatMap((p) => (p.sessionId ? [p.sessionId] : []));
  if (ids.length) await d.check(ids);
  return stopThen(picks, { ing: "deleting", ed: "deleted" }, d.forget, d.trash);
}

export const trashChats = (ids: string[]): Promise<TrashAnswer> => apiJson<TrashAnswer>("POST", `${BASE}/trash`, { json: { ids } });
/** Asks the trash route whether it would delete `ids`, without deleting (409 names why not). */
export const checkTrash = (ids: string[]): Promise<unknown> => apiJson("POST", `${BASE}/trash`, { json: { ids, dryRun: true } });
/** "Empty archive": every archived chat of the project goes to the trash. */
export const emptyArchive = (root: string): Promise<TrashAnswer> => apiJson<TrashAnswer>("POST", `${BASE}/trash`, { json: { root, archived: true } });
export const undoDelete = (batch: string): Promise<{ sessions: string[] }> => apiJson("POST", `${BASE}/untrash`, { json: { batch } });
export const cleanupPreview = (root: string): Promise<CleanupPreview> => apiJson<CleanupPreview>("GET", `${BASE}/cleanup?${new URLSearchParams({ root })}`);
/** Archives the project's chats idle more than `days`; `ids` is what to unarchive for Undo. */
export const archiveStale = (root: string, days: number): Promise<{ archived: number; ids: string[] }> => apiJson("POST", `${BASE}/archive-stale`, { json: { root, days } });

/** "Deleted 3 chats." plus what was skipped and why. */
export function deletedText(a: TrashAnswer): string {
  const n = a.trashed.length;
  const skip = a.skipped.length ? ` ${a.skipped.length} kept as they are (${a.skipped[0]!.reason}).` : "";
  return `Deleted ${n} chat${n === 1 ? "" : "s"}.${skip}${a.more ? " More are left; run it again." : ""}`;
}
