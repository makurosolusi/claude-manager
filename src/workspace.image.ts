// The one image sniffer of the Workspace: the server (on upload) and the host (before it builds content blocks) agree on it.

export type ImageType = { ext: "png" | "jpg" | "gif" | "webp"; mediaType: string };

const ascii = (b: Uint8Array, at: number, s: string) => b.length >= at + s.length && [...s].every((c, i) => b[at + i] === c.charCodeAt(0));

/** The raster image type by magic bytes (never by file name): png, jpeg, gif (87a or 89a), webp; else null. */
export function sniffImage(b: Uint8Array): ImageType | null {
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x)) return { ext: "png", mediaType: "image/png" };
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: "jpg", mediaType: "image/jpeg" };
  if (ascii(b, 0, "GIF87a") || ascii(b, 0, "GIF89a")) return { ext: "gif", mediaType: "image/gif" };
  if (ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP")) return { ext: "webp", mediaType: "image/webp" };
  return null;
}
