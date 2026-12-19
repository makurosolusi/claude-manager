import { useEffect, useRef, useState } from "react";
import { imageTooLargeText, MAX_ATTACHMENTS, MAX_IMAGE_BYTES, MAX_UPLOAD_BYTES } from "../../workspace.limits.ts";
import { getSession, loadSession } from "./api.write.ts";

/** Largest image (bytes) and most images per message (PLAN/workspace decision 5). */
export const IMAGE_MAX_BYTES = MAX_IMAGE_BYTES;
export const IMAGES_PER_MESSAGE = MAX_ATTACHMENTS;
/** Largest other file (bytes), the same limit the server enforces. */
export const FILE_MAX_BYTES = MAX_UPLOAD_BYTES;
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const UPLOAD_PATH = "/api/workspace/upload";
const MB = 1024 * 1024;

export interface Attachment {
  key: string;
  name: string;
  image: boolean;
  status: "uploading" | "done" | "error";
  /** 0-100 while uploading. */
  progress: number;
  error?: string;
  /** Staged id (images, sent with the message). */
  id?: string;
  /** Project-relative path (other files, mentioned in the message text). */
  path?: string;
  /** Object URL of the picked image, for the chip thumbnail; revoked by `revokePreviews` when the chip goes away. */
  preview?: string;
}

/** Names a paste or screenshot gets by default ("image.png", "image-1.png", "Pasted image…", "Screenshot 2026-…"): they say nothing, so the chip hides them. */
const GENERIC_NAME = /^(?:(?:image|img|photo|picture|clipboard|untitled|pasted)(?:[ _-]?\(?\d+\)?)?|(?:pasted[ _-]?image|screen[ _-]?shot)\b.*)(?:\.\w{2,5})?$/i;
export const isGenericName = (name: string): boolean => GENERIC_NAME.test(name.trim());

/** Frees the object URLs of these attachments' previews. */
export function revokePreviews(items: readonly Pick<Attachment, "preview">[]): void {
  for (const a of items) if (a.preview) URL.revokeObjectURL(a.preview);
}

export const isImage = (f: Pick<File, "type">): boolean => IMAGE_TYPES.includes(f.type);

/** Why `file` cannot be attached (given the images already on the message), or null. Wording is for the owner. */
export function validateAttachment(file: Pick<File, "name" | "type" | "size">, imagesSoFar: number): string | null {
  if (file.size === 0) return `${file.name} is empty.`;
  if (isImage(file)) {
    if (file.size > IMAGE_MAX_BYTES) return imageTooLargeText(file.name, file.size);
    if (imagesSoFar >= IMAGES_PER_MESSAGE) return `You can add up to ${IMAGES_PER_MESSAGE} images to one message.`;
    return null;
  }
  return file.size > FILE_MAX_BYTES ? `${file.name} is over ${FILE_MAX_BYTES / MB} MB.` : null;
}

/** The message text with the saved files named, so Claude knows where to look. */
export function textWithFiles(text: string, items: readonly Attachment[]): string {
  const paths = items.flatMap((a) => (a.path ? [a.path] : []));
  return paths.length ? `${text.trimEnd()}\n\nAttached files:\n${paths.map((p) => `- ${p}`).join("\n")}` : text;
}

/** Where an upload goes: a project folder (`dir` "" is the project root), or the chat's image staging area. */
export type UploadTarget = { rootId: string; dir?: string } | { chat: true };

/** Uploads one file, reporting progress (fetch has no upload progress, XHR does). Resolves with the server's `{ id }` (chat image) or `{ path }` (file saved in the project). */
export function uploadFile(file: File, target: UploadTarget, token: string, onProgress: (pct: number) => void): Promise<{ id?: string; path?: string }> {
  return new Promise((resolve, reject) => {
    const q = "chat" in target ? "chat=1" : `root=${encodeURIComponent(target.rootId)}${target.dir ? `&dir=${encodeURIComponent(target.dir)}` : ""}`;
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${UPLOAD_PATH}?${q}&name=${encodeURIComponent(file.name)}`);
    xhr.setRequestHeader("X-CM-Token", token);
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onerror = () => reject(new Error("The upload did not reach the dashboard."));
    xhr.onload = () => {
      let body: { id?: string; path?: string; error?: string } = {};
      try { body = JSON.parse(xhr.responseText); } catch { /* a non-JSON body (proxy error page): the status line below says enough */ }
      if (xhr.status >= 200 && xhr.status < 300 && (body.id || body.path)) resolve({ ...(body.id ? { id: body.id } : {}), ...(body.path ? { path: body.path } : {}) });
      else reject(new Error(body.error ?? `Upload failed (${xhr.status}).`));
    };
    xhr.send(file);
  });
}

/** `items` plus the given staged images as finished image chips (one already there, by id, is not added twice). */
export function restoredItems(items: readonly Attachment[], images: readonly { id: string; name?: string }[], nextKey: () => string): Attachment[] {
  const fresh = images.filter((im) => !items.some((a) => a.id === im.id));
  return [...items, ...fresh.map((im): Attachment => ({ key: nextKey(), name: im.name || "pasted image", image: true, status: "done", progress: 100, id: im.id }))];
}

/** Attachments of the message being written: validates, uploads in the background, and exposes progress, removal and errors. */
export function useAttachments(rootId: string | undefined) {
  const [items, setItems] = useState<Attachment[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const count = useRef(0);
  const live = useRef(items);
  live.current = items;
  useEffect(() => () => revokePreviews(live.current), []); // leaving the composer frees what is still attached
  const patch = (key: string, p: Partial<Attachment>) => setItems((l) => l.map((x) => (x.key === key ? { ...x, ...p } : x)));

  const add = async (files: readonly File[]) => {
    const refused: string[] = [];
    let images = items.filter((a) => a.image).length;
    const token = (getSession() ?? (await loadSession().catch(() => null)))?.token ?? "";
    for (const file of files) {
      const why = validateAttachment(file, images);
      if (why) { refused.push(why); continue; }
      const key = `a${++count.current}`;
      if (isImage(file)) images++;
      const preview = isImage(file) ? URL.createObjectURL(file) : undefined; // outside the updater: StrictMode runs updaters twice
      setItems((l) => [...l, { key, name: file.name || "pasted image", image: isImage(file), status: "uploading", progress: 0, ...(preview ? { preview } : {}) }]);
      uploadFile(file, isImage(file) ? { chat: true } : { rootId: rootId ?? "" }, token, (progress) => patch(key, { progress })).then(
        (r) => patch(key, { status: "done", progress: 100, ...r }),
        (e: unknown) => patch(key, { status: "error", error: (e as Error).message }),
      );
    }
    setNotice(refused.length ? refused.join(" ") : null);
  };

  return {
    items,
    notice,
    add,
    remove: (key: string) => { revokePreviews(live.current.filter((x) => x.key === key)); setItems((l) => l.filter((x) => x.key !== key)); },
    clear: () => { revokePreviews(live.current); setItems([]); setNotice(null); },
    /** Puts back the images of a send that failed (still staged), unless already there. */
    restore: (images: readonly { id: string; name?: string }[]) => setItems((l) => restoredItems(l, images, () => `a${++count.current}`)),
    /** Sending waits while any file is still going up. */
    uploading: items.some((a) => a.status === "uploading"),
    failed: items.some((a) => a.status === "error"),
  };
}
