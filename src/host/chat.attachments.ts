import { readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import type { PictureTag } from "../attachments/picture.marks.ts";
import { CliError } from "../cli.error.ts";
import { sniffImage } from "../workspace.image.ts";
import { imageTooLargeText, MAX_ATTACHMENTS, MAX_IMAGE_BYTES } from "../workspace.limits.ts";

// Image attachments for a chat turn: staged upload ids → Claude `image` content blocks (real user-line shape: test/fixtures/stream-json/real/).

/** Max images per message. */
export const IMAGES_MAX = MAX_ATTACHMENTS;
/** Max bytes per image. */
export const IMAGE_MAX_BYTES = MAX_IMAGE_BYTES;

export interface ImageBlock {
  type: "image";
  source: { type: "base64"; media_type: string; data: string };
  /** What its label says; host only, `wireContent` takes it off. */
  tag?: PictureTag;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Where the server stages uploaded files (`<appDir>/workspace/uploads/<uuid>`). */
export const uploadsDir = () => join(appDir(), "workspace", "uploads");

/**
 * Reads the staged uploads `ids` (UUIDs) and returns one base64 image block each. 400 on a bad id, more than
 * `IMAGES_MAX`, a missing file, a file over `IMAGE_MAX_BYTES` or one that is not png/jpeg/gif/webp.
 */
export async function imageBlocks(ids: readonly string[], dir = uploadsDir()): Promise<ImageBlock[]> {
  if (ids.length > IMAGES_MAX) throw new CliError(`too many images: ${ids.length} (max ${IMAGES_MAX})`, 1, "invalid");
  return Promise.all(ids.map(async (id, i) => {
    if (!UUID_RE.test(id)) throw new CliError(`invalid attachment id ${JSON.stringify(id)}: expected a UUID`, 1, "invalid");
    const file = Bun.file(join(dir, id));
    if (!(await file.exists())) throw new CliError(`attachment ${id} not found`, 1, "not_found");
    if (file.size > IMAGE_MAX_BYTES) throw new CliError(imageTooLargeText(`Image ${i + 1}`, file.size), 1, "invalid");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const mediaType = sniffImage(bytes)?.mediaType;
    if (!mediaType) throw new CliError(`attachment ${id} is not a png, jpeg, gif or webp image`, 1, "invalid");
    return { type: "image", source: { type: "base64", media_type: mediaType, data: Buffer.from(bytes).toString("base64") } };
  }));
}

/** Staged uploads older than this are never sent any more: the sweep removes them. */
export const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
/** How often the host sweeps the staged uploads. */
export const UPLOAD_SWEEP_MS = 60 * 60 * 1000;

/** Deletes staged uploads untouched for `UPLOAD_TTL_MS` (an image is read once, when its message is sent). Returns how many went; a file that cannot be removed is logged and left. */
export function sweepUploads(log: (m: string) => void, now = Date.now(), dir = uploadsDir()): number {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0; // nothing was ever staged
    log(`uploads: cannot list ${dir}: ${err instanceof Error ? err.message : String(err)}`);
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    try {
      const file = join(dir, name);
      if (now - statSync(file).mtimeMs <= UPLOAD_TTL_MS) continue;
      rmSync(file, { force: true });
      removed++;
    } catch (err) {
      log(`uploads: cannot sweep ${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return removed;
}
