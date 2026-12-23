import type { AttachmentRef } from "../../attachments/attachments.types.ts";
import { pictureNumbers } from "../../attachments/picture.marks.ts";

/** The picture a number stands for: its place in the images of the message that carries it. */
export interface PictureSource { images: readonly AttachmentRef[]; index: number; owner?: string }
export type Pictures = ReadonlyMap<number, PictureSource>;
export const NO_PICTURES: Pictures = new Map();

/** The numbered pictures of one message; `owner` is its uuid once it is stored. */
export function picturesOf(images: readonly AttachmentRef[] | undefined, owner?: string): Pictures {
  if (!images?.length) return NO_PICTURES;
  return new Map(pictureNumbers(images).flatMap((n, index) => (n === null ? [] : [[n, { images, index, ...(owner === undefined ? {} : { owner }) }] as const])));
}

/** What a mark means in each message: the owner's own pictures in his; in a reply, his latest message before it that has a picture with that number. `last`: for the text still streaming. */
export function pictureTrail(messages: readonly { id: string; role: string; images?: readonly AttachmentRef[] }[]): { at: ReadonlyMap<string, Pictures>; last: Pictures } {
  const at = new Map<string, Pictures>();
  let now = NO_PICTURES;
  for (const m of messages) {
    const own = m.role === "user" ? picturesOf(m.images, m.id) : NO_PICTURES;
    if (own.size) now = new Map([...now, ...own]);
    at.set(m.id, m.role === "user" ? own : now);
  }
  return { at, last: now };
}
