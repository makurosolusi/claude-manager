import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertTestWriteSafe } from "../app.paths.ts";
import { blobPath, thumbPath, thumbsDir } from "./attachments.store.ts";
import { THUMB_EDGE_PX } from "./storage.types.ts";
import type { FileTotals } from "./storage.types.ts";

// Small previews of stored images (`<attachmentsDir>/thumbs/<sha>.webp`), built on first ask with Bun's built-in image
// codec, so a chat's image strip does not load each full image into a 112 px box. A thumbnail is a cache: it can always be rebuilt.

const WEBP_QUALITY = 80;
/** A temp file older than this is a crashed write. */
const TMP_GRACE_MS = 60 * 60 * 1000;

/** The thumbnail file of stored image `sha` (built and cached on first call), or null when the image is gone or cannot be decoded. */
export async function thumbFor(sha: string, log: (m: string) => void = console.warn): Promise<string | null> {
  const path = thumbPath(sha);
  if (existsSync(path)) return path;
  const src = Bun.file(blobPath(sha));
  if (!(await src.exists())) return null;
  let bytes: Uint8Array;
  try {
    bytes = await new Bun.Image(await src.bytes()).resize(THUMB_EDGE_PX, THUMB_EDGE_PX, { fit: "inside", withoutEnlargement: true }).webp({ quality: WEBP_QUALITY }).bytes();
  } catch (err) {
    log(`attachments: no thumbnail for ${sha}, the full image is served: ${(err as Error).message}`);
    return null;
  }
  assertTestWriteSafe(path);
  mkdirSync(thumbsDir(), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, bytes, { mode: 0o600 });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`attachments: cannot store thumbnail ${sha}: ${(err as Error).message}`, { cause: err });
  }
  return path;
}

/** Every thumbnail file with its size, or none when the folder does not exist yet. */
function thumbFiles(): { name: string; bytes: number; mtimeMs: number }[] {
  let names: string[];
  try {
    names = readdirSync(thumbsDir());
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`attachments: cannot list thumbnails: ${(err as Error).message}`, { cause: err });
  }
  return names.map((name) => {
    const st = statSync(join(thumbsDir(), name));
    return { name, bytes: st.size, mtimeMs: st.mtimeMs };
  });
}

/** Count and size of the thumbnails on disk. */
export const thumbTotals = (): FileTotals => thumbFiles().reduce((t, f) => ({ files: t.files + 1, bytes: t.bytes + f.bytes }), { files: 0, bytes: 0 });

/** Deletes thumbnails whose image file is gone, and temp files of a crashed write; returns how many went. */
export function sweepThumbs(log: (m: string) => void, now = Date.now()): number {
  let removed = 0;
  for (const f of thumbFiles()) {
    const tmp = f.name.endsWith(".tmp");
    const sha = f.name.endsWith(".webp") ? f.name.slice(0, -".webp".length) : null;
    if (tmp ? now - f.mtimeMs <= TMP_GRACE_MS : sha !== null && existsSync(blobPath(sha))) continue;
    try {
      rmSync(join(thumbsDir(), f.name), { force: true });
      removed++;
    } catch (err) {
      log(`attachments: cannot remove thumbnail ${f.name}: ${(err as Error).message}`);
    }
  }
  return removed;
}
