// Finds the base64 image blocks of a user line's content (stream-json and transcript share the shape:
// test/fixtures/stream-json/real/approval-setmode.jsonl:6). The order here is the `n` of a transcript key, so the
// reader and the server agree on it: top-level images first, then the images inside each tool_result, in order.

import { isEarlierPicture } from "./picture.marks.ts";

type Json =Record<string, any>; // Claude Code's line shapes are untyped and change between versions

/** One image block found in a line; `toolUseId` set when it sits inside a tool_result, `earlier` when the host sent it along from an earlier message. */
export interface FoundImage { toolUseId: string | null; mime: string; data: string; earlier?: true }

const imageOf = (b: Json, toolUseId: string | null): FoundImage | null =>
  b?.type === "image" && b.source?.type === "base64" && typeof b.source.data === "string" && typeof b.source.media_type === "string"
    ? { toolUseId, mime: b.source.media_type, data: b.source.data } : null;

/** Every base64 image of a content array, in key order. */
export function imagesOfContent(content: unknown): FoundImage[] {
  if (!Array.isArray(content)) return [];
  const top = content.flatMap((b: Json, i): FoundImage[] => { const f = imageOf(b, null); return f ? [isEarlierPicture(content, i) ? { ...f, earlier: true } : f] : []; });
  const inTools = content.filter((b: Json) => b?.type === "tool_result" && Array.isArray(b.content)).flatMap((b: Json) =>
    (b.content as Json[]).map((c) => imageOf(c, typeof b.tool_use_id === "string" ? b.tool_use_id : "")).filter((x): x is FoundImage => !!x));
  return [...top, ...inTools];
}

/** Decoded size of a base64 string, without decoding it. */
export const base64Size = (data: string): number => Math.max(0, Math.floor((data.length * 3) / 4) - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0));

export const sha256Of = (bytes: Uint8Array): string => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

/** An image as a chat event carries it: its ref (key = sha256 of the bytes) plus, host-only, the base64 (`publicEvent` drops it). */
export type EventImage = { key: string; mime: string; size: number; name?: string; earlier?: boolean; data?: string };

/** The event form of a found image: hashed once here, so the host can store it under the same key the page asks for. */
export function eventImageOf(f: Pick<FoundImage, "mime" | "data" | "earlier">): EventImage {
  const bytes = Buffer.from(f.data, "base64");
  return { key: sha256Of(bytes), mime: f.mime, size: bytes.byteLength, ...(f.earlier ? { earlier: true } : {}), data: f.data };
}
