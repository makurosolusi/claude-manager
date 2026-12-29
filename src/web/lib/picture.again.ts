import { useSyncExternalStore } from "react";
import { attachmentUrl } from "../../attachments/attachments.types.ts";

// "Use again" on a picture in the chat: it goes into the open message box as a new picture. A box says it takes pictures while it is on
// the page; without one the button is not there.

/** A stored picture; `key` names its file. */
export interface OldPicture { key: string; mime: string; name?: string }
/** A stored picture, or a file that was just made (an edited one). For a file, false says the box refused it. */
type Take = (picture: OldPicture | File) => boolean | void;

let take: Take | null = null;
const listeners = new Set<() => void>();
const set = (next: Take | null) => { take = next; listeners.forEach((fn) => fn()); };

/** The message box takes old pictures until the returned cleanup runs. */
export function onPictureAgain(fn: Take): () => void {
  set(fn);
  return () => { if (take === fn) set(null); };
}

const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
const current = () => take;
/** Puts a picture into the open message box; null when there is none. */
export const usePictureAgain = (): Take | null => useSyncExternalStore(subscribe, current, current);

/** The picture as a file, to be added like a pasted one. */
export async function pictureFile(p: OldPicture, fetcher: typeof fetch = fetch): Promise<File> {
  const res = await fetcher(attachmentUrl(p.key));
  if (!res.ok) throw new Error(res.status === 404 ? "It is no longer on this computer" : `The dashboard answered ${res.status}`);
  const blob = await res.blob();
  const type = blob.type || p.mime;
  return new File([blob], p.name ?? `image.${type.split("/")[1] ?? "png"}`, { type });
}
