// Pasting and dropping pictures into a note: pick the image files out of the clipboard or the drop, upload each, then insert it. Pure; the
// editor bundle and the tests pass the upload and insert steps in.
import { words } from "../../lang/lang.ts";
import { MAX_UPLOAD_BYTES } from "../../workspace.limits.ts";

export const NOTE_IMAGE_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const MB = 1024 * 1024;

/** The picture files among `files` (a paste or a drop also carries text and other files, which the editor handles itself). */
export const imageFiles = (files: ArrayLike<File> | null | undefined): File[] => Array.from(files ?? []).filter((f) => NOTE_IMAGE_TYPES.includes(f.type));

const SAY = words(
  { image: "The image", empty: (name: string) => `${name} is empty.`, over: (name: string, mb: number) => `${name} is over ${mb} MB.`, notAdded: (name: string, why: string) => `${name} was not added: ${why}` },
  { image: "Gambar", empty: (name) => `${name} kosong.`, over: (name, mb) => `${name} lebih dari ${mb} MB.`, notAdded: (name, why) => `${name} tidak ditambahkan: ${why}` },
);
/** The words of a refused picture. The editor bundle holds no language of its own: the page passes `imageWords()` in. */
export type ImageWords = ReturnType<typeof SAY>;
export const imageWords = (): ImageWords => SAY();

/** Why a picture cannot be added, in the owner's words, or null. */
export function imageProblem(f: Pick<File, "name" | "size">, t: ImageWords = SAY()): string | null {
  if (f.size === 0) return t.empty(f.name || t.image);
  // A picture over the note limit is scaled down on upload (notes.client.ts); this is only what the page will take at all.
  return f.size > MAX_UPLOAD_BYTES ? t.over(f.name || t.image, MAX_UPLOAD_BYTES / MB) : null;
}

/**
 * Uploads each picture in order and inserts it as soon as it is saved. A picture that cannot be added is reported through `fail`
 * and the others still go in. Resolves with how many were inserted.
 */
export async function addImages(files: readonly File[], upload: (f: File) => Promise<{ url: string }>, insert: (url: string, alt: string) => void, fail: (message: string) => void, t: ImageWords = SAY()): Promise<number> {
  let added = 0;
  for (const f of files) {
    const problem = imageProblem(f, t);
    if (problem) { fail(problem); continue; }
    try {
      insert((await upload(f)).url, f.name.replace(/\.[a-z0-9]+$/i, ""));
      added++;
    } catch (e) {
      fail(t.notAdded(f.name || t.image, e instanceof Error ? e.message : String(e)));
    }
  }
  return added;
}
