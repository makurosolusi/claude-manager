// Pasting and dropping pictures into a note: pick the image files out of the clipboard or the drop, upload each, then insert it. Pure; the
// editor bundle and the tests pass the upload and insert steps in.
import { NOTE_IMAGE_MAX_BYTES } from "../../notes/notes.types.ts";

export const NOTE_IMAGE_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const MB = 1024 * 1024;

/** The picture files among `files` (a paste or a drop also carries text and other files, which the editor handles itself). */
export const imageFiles = (files: ArrayLike<File> | null | undefined): File[] => Array.from(files ?? []).filter((f) => NOTE_IMAGE_TYPES.includes(f.type));

/** Why a picture cannot be added, in the owner's words, or null. */
export function imageProblem(f: Pick<File, "name" | "size">): string | null {
  if (f.size === 0) return `${f.name || "The image"} is empty.`;
  return f.size > NOTE_IMAGE_MAX_BYTES ? `${f.name || "The image"} is over ${NOTE_IMAGE_MAX_BYTES / MB} MB.` : null;
}

/**
 * Uploads each picture in order and inserts it as soon as it is saved. A picture that cannot be added is reported through `fail`
 * and the others still go in. Resolves with how many were inserted.
 */
export async function addImages(files: readonly File[], upload: (f: File) => Promise<{ url: string }>, insert: (url: string, alt: string) => void, fail: (message: string) => void): Promise<number> {
  let added = 0;
  for (const f of files) {
    const problem = imageProblem(f);
    if (problem) { fail(problem); continue; }
    try {
      insert((await upload(f)).url, f.name.replace(/\.[a-z0-9]+$/i, ""));
      added++;
    } catch (e) {
      fail(`${f.name || "The image"} was not added: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return added;
}
