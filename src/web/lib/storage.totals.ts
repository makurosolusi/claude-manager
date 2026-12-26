import type { FileTotals, StorageSummary } from "../../attachments/storage.types.ts";

/** The images you deleted (what the server keeps for restore, minus what deleted chats hold): what Empty deleted images removes. */
export const deletedTotals = (s: StorageSummary): FileTotals =>
  ({ files: Math.max(0, s.trash.files - s.heldByTrashedChats.files), bytes: Math.max(0, s.trash.bytes - s.heldByTrashedChats.bytes) });
