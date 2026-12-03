import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { MAX_ATTACHMENTS, MAX_IMAGE_BYTES } from "../workspace.limits.ts";

// Image attachments for a chat turn: staged upload ids → Claude `image` content blocks (real user-line shape: test/fixtures/stream-json/real/).

/** Max images per message. */
export const IMAGES_MAX = MAX_ATTACHMENTS;
/** Max bytes per image. */
export const IMAGE_MAX_BYTES = MAX_IMAGE_BYTES;

export interface ImageBlock {
  type: "image";
  source: { type: "base64"; media_type: string; data: string };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ascii = (b: Uint8Array, at: number, s: string) => [...s].every((c, i) => b[at + i] === c.charCodeAt(0));

/** Where the server stages uploaded files (`<appDir>/workspace/uploads/<uuid>`). */
export const uploadsDir = () => join(appDir(), "workspace", "uploads");

/** The image type by its magic bytes (png, jpeg, gif, webp), else null. The file name is never trusted. */
export function sniffImage(b: Uint8Array): string | null {
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x)) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 6 && (ascii(b, 0, "GIF87a") || ascii(b, 0, "GIF89a"))) return "image/gif";
  if (b.length >= 12 && ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP")) return "image/webp";
  return null;
}

/**
 * Reads the staged uploads `ids` (UUIDs) and returns one base64 image block each. 400 on a bad id, more than
 * `IMAGES_MAX`, a missing file, a file over `IMAGE_MAX_BYTES` or one that is not png/jpeg/gif/webp.
 */
export async function imageBlocks(ids: readonly string[], dir = uploadsDir()): Promise<ImageBlock[]> {
  if (ids.length > IMAGES_MAX) throw new CliError(`too many images: ${ids.length} (max ${IMAGES_MAX})`, 1, "invalid");
  return Promise.all(ids.map(async (id) => {
    if (!UUID_RE.test(id)) throw new CliError(`invalid attachment id ${JSON.stringify(id)}: expected a UUID`, 1, "invalid");
    const file = Bun.file(join(dir, id));
    if (!(await file.exists())) throw new CliError(`attachment ${id} not found`, 1, "not_found");
    if (file.size > IMAGE_MAX_BYTES) throw new CliError(`attachment ${id} is ${file.size} bytes; the limit is ${IMAGE_MAX_BYTES}`, 1, "invalid");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const mediaType = sniffImage(bytes);
    if (!mediaType) throw new CliError(`attachment ${id} is not a png, jpeg, gif or webp image`, 1, "invalid");
    return { type: "image", source: { type: "base64", media_type: mediaType, data: Buffer.from(bytes).toString("base64") } };
  }));
}
