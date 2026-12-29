import type { NoteView } from "./rethink.types.ts";

/** After this many ways of one note failed, the next one needs a new note. */
export const FAILED_WAYS_MAX = 2;

/** What a note with a failed way and none on trial asks for before the next patch; null when it asks for nothing. */
export function spentWays(note: Pick<NoteView, "at" | "ways"> | null, skippedAt: number): "next" | "new" | null {
  if (!note || skippedAt > note.at || note.ways.some((w) => w.state === "trying" || w.state === "worked")) return null;
  const failed = note.ways.filter((w) => w.state === "failed").length;
  if (!failed) return null;
  return failed >= FAILED_WAYS_MAX || !note.ways.some((w) => w.state === "open") ? "new" : "next";
}
