import { base64Size, imagesOfContent } from "../attachments/attachments.blocks.ts";
import { transcriptKey, type AttachmentRef } from "../attachments/attachments.types.ts";

// Image refs of a transcript entry for the history API: never the base64 itself (a page stays light), only a transcript key the
// attachments route reads the one line back by. The server swaps in stored blobs (attachments.resolve.ts) where it has them.

type Json = Record<string, any>; // transcript entries are untyped, internal to Claude Code and change between versions

/** Raw marker of an image block in a line; inside JSON strings quotes are escaped, so it only matches a real block. */
export const IMAGE_MARK = '"type":"image"';

const refsOf = (e: Json, sessionId: string, offset: number) =>
  imagesOfContent(e.message?.content).map((f, n) => ({ toolUseId: f.toolUseId, ref: { key: transcriptKey(sessionId, offset, n), mime: f.mime, size: base64Size(f.data), ...(f.earlier ? { earlier: true } : {}) } as AttachmentRef }));

/** The images the owner attached to a user entry, in order. */
export const userImagesOf = (e: Json, sessionId: string, offset: number): AttachmentRef[] =>
  refsOf(e, sessionId, offset).filter((x) => x.toolUseId === null).map((x) => x.ref);

/** The images inside the entry's tool results, by tool call id. */
export function toolImagesOf(e: Json, sessionId: string, offset: number): Map<string, AttachmentRef[]> {
  const out = new Map<string, AttachmentRef[]>();
  for (const x of refsOf(e, sessionId, offset)) if (x.toolUseId) out.set(x.toolUseId, [...(out.get(x.toolUseId) ?? []), x.ref]);
  return out;
}
