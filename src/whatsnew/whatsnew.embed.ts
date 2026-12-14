import { copyFileSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MEDIA_SOURCE_DIR, NOTES_FILE, notesFromRepo } from "./whatsnew.source.ts";
import type { ReleaseNotes } from "./whatsnew.types.ts";

// Build step: writes the notes and the images they show to a folder the binary embeds (scripts/build.ts).

/** Largest image one item may carry, in bytes. */
export const MAX_IMAGE_BYTES = 200 * 1024;
/** Largest total of all embedded images, in bytes. */
export const MAX_IMAGES_BYTES = 2 * 1024 * 1024;

/** Writes `<dir>/notes.json` and the referenced images from the checkout at `root`; throws when an image is missing or too big. */
export function writeWhatsnew(dir: string, root: string, version?: string, builtAt?: string): ReleaseNotes {
  const notes = notesFromRepo(root, version, builtAt);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const images = [...new Set(notes.releases.flatMap((r) => r.items.flatMap((i) => (i.image ? [i.image] : []))))];
  let total = 0;
  for (const name of images) {
    const src = join(root, MEDIA_SOURCE_DIR, name);
    if (name === NOTES_FILE || !existsSync(src)) throw new Error(`whatsnew: image ${name} is not in ${MEDIA_SOURCE_DIR}`);
    const size = statSync(src).size;
    if (size > MAX_IMAGE_BYTES) throw new Error(`whatsnew: image ${name} is ${size} bytes, over the ${MAX_IMAGE_BYTES}-byte cap`);
    total += size;
    if (total > MAX_IMAGES_BYTES) throw new Error(`whatsnew: images total over the ${MAX_IMAGES_BYTES}-byte cap at ${name}`);
    copyFileSync(src, join(dir, name));
  }
  writeFileSync(join(dir, NOTES_FILE), JSON.stringify(notes));
  return notes;
}
