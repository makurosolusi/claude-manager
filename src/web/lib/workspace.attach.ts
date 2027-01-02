import { useEffect, useRef, useState } from "react";
import { withoutPicture } from "../../attachments/picture.marks.ts";
import { words } from "../../lang/lang.ts";
import { imageNotShrunkText, MAX_ATTACHMENTS, MAX_IMAGE_BYTES, MAX_UPLOAD_BYTES } from "../../workspace.limits.ts";
import { getSession, loadSession } from "./api.write.ts";
import type { DraftImage } from "./chat.draft.ts";
import { lazyCode } from "./lazy.page.tsx";
import { line, onLineBack } from "./line.ts";
import { onWake } from "./managers.socket.ts";
import { uploadId, uploadInParts, xhrSend } from "./upload.parts.ts";
import { whileUploading } from "./uploads.busy.ts";

const SMALL = lazyCode("small picture", () => import("./picture.small.ts"));

/** Largest image (bytes) that is sent (a bigger pick is scaled down first) and most images per message (PLAN/workspace decision 5). */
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
  /** Uploading, with the connection lost: another try is coming. */
  waiting?: boolean;
  error?: string;
  /** Staged id (images, sent with the message). */
  id?: string;
  /** Project-relative path (other files, mentioned in the message text). */
  path?: string;
  /** Object URL of the picked image, for the chip thumbnail; revoked by `revokePreviews` when the chip goes away. */
  preview?: string;
  /** Small JPEG data URL of an image, saved with the draft so the chip can show it again after leaving the page. */
  thumb?: string;
  /** The id of a draft image the host swept: kept with the draft, never sent. */
  expiredId?: string;
  /** The picture itself, while this page has it: what drawing on it starts from. Absent for one that came back with a draft. */
  file?: File;
  /** The picture as it was before it was drawn on, for "Undo drawing"; gone once the message is sent. */
  original?: Picture;
}
/** What drawing on a picture replaces; its place, number and name stay. */
type Picture = Pick<Attachment, "file" | "preview" | "thumb" | "id">;
const pictureOf = ({ file, preview, thumb, id }: Attachment): Picture => ({ file, preview, thumb, id });

/** Frees the object URLs of these attachments' previews, the undrawn ones included. */
export function revokePreviews(items: readonly Pick<Attachment, "preview" | "original">[]): void {
  for (const a of items) for (const url of [a.preview, a.original?.preview]) if (url) URL.revokeObjectURL(url);
}

const SAY = words(
  {
    empty: (name: string) => `${name} is empty.`, tooMany: (n: number) => `You can add up to ${n} images to one message.`, over: (name: string, mb: number) => `${name} is over ${mb} MB.`,
    pasted: "pasted image",
    expired: "Image expired, paste it again", drawing: (why: string) => `Your drawing was not saved, so the picture is as it was. ${why}`,
  },
  {
    empty: (name) => `${name} kosong.`, tooMany: (n) => `Paling banyak ${n} gambar dalam satu pesan.`, over: (name, mb) => `${name} lebih dari ${mb} MB.`,
    pasted: "gambar tempelan",
    expired: "Gambar sudah kedaluwarsa, tempel lagi", drawing: (why) => `Coretan tidak tersimpan, jadi gambarnya tetap seperti semula. ${why}`,
  },
);

export const isImage =(f: Pick<File, "type">): boolean => IMAGE_TYPES.includes(f.type);

/** Why `file` cannot be attached (given the images already on the message), or null. Wording is for the owner. */
export function validateAttachment(file: Pick<File, "name" | "type" | "size">, imagesSoFar: number): string | null {
  if (file.size === 0) return SAY().empty(file.name);
  if (file.size > FILE_MAX_BYTES) return SAY().over(file.name, FILE_MAX_BYTES / MB);
  return isImage(file) && imagesSoFar >= IMAGES_PER_MESSAGE ? SAY().tooMany(IMAGES_PER_MESSAGE) : null;
}

/** The message text with the saved files named, so Claude knows where to look. */
export function textWithFiles(text: string, items: readonly Attachment[]): string {
  const paths = items.flatMap((a) => (a.path ? [a.path] : []));
  return paths.length ? `${text.trimEnd()}\n\nAttached files:\n${paths.map((p) => `- ${p}`).join("\n")}` : text;
}

/** Where an upload goes: a project folder (`dir` "" is the project root), or the chat's image staging area. */
export type UploadTarget = { rootId: string; dir?: string } | { chat: true };

/** The upload route's query. A `dir` is always sent when given, "" included: without one the server files the upload under uploads/ (the composer's attachments). */
export function uploadQuery(target: UploadTarget, name: string): string {
  const q = new URLSearchParams();
  if ("chat" in target) q.set("chat", "1");
  else {
    q.set("root", target.rootId);
    if (target.dir !== undefined) q.set("dir", target.dir);
  }
  q.set("name", name);
  return q.toString();
}

/** The picture's smaller copy, at most `max` bytes (`smallPicture`). When the code that makes one does not load: the picture itself if it fits, else a refusal. */
export const smallCopy = (file: File, code: Pick<typeof SMALL, "once"> = SMALL, max: number = MAX_IMAGE_BYTES): Promise<File> =>
  code.once().then(({ smallPicture }) => smallPicture(file, undefined, max), (err: Error) => {
    if (file.size > max) throw new Error(imageNotShrunkText(file.name, file.size), { cause: err });
    console.warn(`${err.message}; ${file.type} goes as it is`);
    return file;
  });

/** Uploads one file, reporting progress; a large chat picture goes as its smaller copy (`smallPicture`). A lost connection is waited out (`onWaiting`) and only the missing bytes go again, until
 *  `signal` aborts. Resolves with the server's `{ id }` (chat image) or `{ path }` (file saved in the project). */
export function uploadFile(file: File, target: UploadTarget, token: string, onProgress: (pct: number) => void, opts: { signal?: AbortSignal; onWaiting?: (waiting: boolean) => void } = {}): Promise<{ id?: string; path?: string }> {
  const run = async () => {
    // Made once, before the address and the parts, so that every retry sends the same bytes. A project file is never touched.
    const body = "chat" in target ? await smallCopy(file) : file;
    const query = `${uploadQuery(target, body.name)}&upload=${uploadId()}`;
    return uploadInParts(
      { file: body, token, onProgress, ...opts, url: (offset) => `${UPLOAD_PATH}?${query}&offset=${offset}&size=${body.size}` },
      {
        send: (part) => xhrSend(part, body.type || "application/octet-stream"),
        later: (fn, ms) => { const timer = setTimeout(fn, ms); return () => clearTimeout(timer); },
        wake: (fn) => {
          const stops = [onWake(fn), onLineBack(line, fn)];
          return () => stops.forEach((stop) => stop());
        },
        renew: async () => (await loadSession()).token ?? "",
        now: () => performance.now(),
      },
    );
  };
  return whileUploading(run());
}

/** The image as the draft and a failed send keep it: id, name and the small preview (`thumb`). */
export const stagedImage = (a: Pick<Attachment, "id" | "name" | "thumb">): DraftImage => ({ id: a.id!, name: a.name, ...(a.thumb ? { thumb: a.thumb } : {}) });

/** The box as its draft keeps it: the pictures that can come back (an expired one keeps its place until removed) and the text with the others' marks taken out, so numbers and pictures still match. */
export function draftOf(text: string, items: readonly Attachment[]): { text: string; images: DraftImage[] } {
  const pictures = items.filter((a) => a.image);
  const images: DraftImage[] = [];
  let kept = text;
  let count = pictures.length;
  for (const a of pictures) {
    if (a.status === "done" && a.id) images.push(stagedImage(a));
    else if (a.original?.id) images.push(stagedImage({ ...a.original, name: a.name })); // its drawn copy is still going up
    else if (a.expiredId) images.push({ id: a.expiredId, name: a.name, expired: true });
    else kept = withoutPicture(kept, images.length + 1, count--, true);
  }
  return { text: kept, images };
}

/** Longest edge (px) and JPEG quality of the preview kept with a draft (about 10-30 KB as a data URL). */
const THUMB_EDGE = 320;
const THUMB_QUALITY = 0.7;

/** A small JPEG data URL of `file`, or undefined when the browser cannot draw it (the chip then says there is no preview). */
export async function makeThumb(file: Blob): Promise<string | undefined> {
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, THUMB_EDGE / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(bmp.width * k));
    c.height = Math.max(1, Math.round(bmp.height * k));
    const ctx = c.getContext("2d");
    if (!ctx) return undefined;
    ctx.fillStyle = "#fff"; // JPEG has no alpha: a transparent screenshot would turn black
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    return c.toDataURL("image/jpeg", THUMB_QUALITY);
  } catch { return undefined; }
}


/** What an expired draft image's chip says, in English. */
export const EXPIRED_IMAGE_NOTICE = "Image expired, paste it again";

/** `items` plus the given staged images as image chips (one already there, by id, is not added twice). An `expired` one comes back as a failed chip that says so and blocks Send until removed; the saved preview is the chip's picture. */
export function restoredItems(items: readonly Attachment[], images: readonly DraftImage[], nextKey: () => string): Attachment[] {
  const fresh = images.filter((im) => !items.some((a) => a.id === im.id || a.expiredId === im.id));
  return [...items, ...fresh.map((im): Attachment => {
    const base = { key: nextKey(), name: im.name || SAY().pasted,image: true, progress: 100, ...(im.thumb ? { thumb: im.thumb, preview: im.thumb } : {}) };
    return im.expired ? { ...base, status: "error", error: SAY().expired, expiredId: im.id } : { ...base, status: "done", id: im.id };
  })];
}

/** Attachments of the message being written: validates, uploads in the background, and exposes progress, removal and errors. */
export function useAttachments(rootId: string | undefined) {
  const [items, setItems] = useState<Attachment[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const count = useRef(0);
  const live = useRef(items);
  live.current = items;
  /** Changes the list for the next render and, at once, for whoever counts it before that (two pastes in a row). */
  const update = (fn: (l: Attachment[]) => Attachment[]) => { live.current = fn(live.current); setItems(fn); };
  const freed = useRef(false);
  // Leaving frees what is still attached. A page that was only hidden shows again, so its dead previews are made anew.
  useEffect(() => {
    if (freed.current) {
      const anew = (p: Pick<Attachment, "file" | "preview" | "thumb">) => (p.preview?.startsWith("blob:") ? (p.file ? URL.createObjectURL(p.file) : p.thumb) : p.preview);
      const revived = new Map(live.current.map((a) => [a.key, { ...a, preview: anew(a), ...(a.original ? { original: { ...a.original, preview: anew(a.original) } } : {}) }]));
      update((l) => l.map((a) => revived.get(a.key) ?? a));
      freed.current = false;
    }
    return () => { revokePreviews(live.current); freed.current = true; };
  }, []);
  const patch = (key: string, p: Partial<Attachment>) => update((l) => l.map((x) => (x.key === key ? { ...x, ...p } : x)));
  /** What stops the upload of each chip that has one. */
  const stops = useRef(new Map<string, AbortController>());
  const begin = (key: string): AbortSignal => {
    const stop = new AbortController();
    stops.current.set(key, stop);
    return stop.signal;
  };
  const halt = (key: string) => { stops.current.get(key)?.abort(); stops.current.delete(key); };

  /** Takes the files that pass the checks, starts their uploads, and returns the numbers its pictures got. */
  const add = (files: readonly File[]): number[] => {
    const refused: string[] = [];
    const taken: { key: string; file: File; signal: AbortSignal }[] = [];
    const numbers: number[] = [];
    let images = live.current.filter((a) => a.image).length;
    for (const file of files) {
      const why = validateAttachment(file, images);
      if (why) { refused.push(why); continue; }
      const key = `a${++count.current}`;
      if (isImage(file)) numbers.push(++images);
      const preview = isImage(file) ? URL.createObjectURL(file) : undefined; // outside the updater: StrictMode runs updaters twice
      update((l) => [...l, { key, name: file.name || SAY().pasted, image: isImage(file), status: "uploading", progress: 0, ...(preview ? { preview, file } : {}) }]);
      if (isImage(file)) void makeThumb(file).then((thumb) => thumb && patch(key, { thumb }));
      taken.push({ key, file, signal: begin(key) });
    }
    setNotice(refused.length ? refused.join(" ") : null);
    void upload(taken);
    return numbers;
  };
  const upload = async (taken: readonly { key: string; file: File; signal: AbortSignal }[]) => {
    const token = (getSession() ?? (await loadSession().catch(() => null)))?.token ?? "";
    for (const { key, file, signal } of taken) {
      uploadFile(file, isImage(file) ? { chat: true } : { rootId: rootId ?? "" }, token, (progress) => patch(key, { progress }), { signal, onWaiting: (waiting) => patch(key, { waiting }) }).then(
        (r) => patch(key, { status: "done", progress: 100, ...r }),
        (e: unknown) => patch(key, { status: "error", error: (e as Error).message }),
      );
    }
  };

  /** Puts the picture as it was back, wherever its drawn copy is by now. */
  const undoDraw = (key: string) => {
    const a = live.current.find((x) => x.key === key);
    if (!a?.original) return;
    halt(key);
    if (a.preview) URL.revokeObjectURL(a.preview);
    patch(key, { ...a.original, original: undefined, status: "done", progress: 100, waiting: undefined, error: undefined });
  };
  /** The drawn copy takes the picture's place. The picture is kept until sending, and is back by itself when the copy cannot be saved. */
  const redraw = async (key: string, png: Blob) => {
    const a = live.current.find((x) => x.key === key);
    if (!a || a.status !== "done") return;
    const file = new File([png], a.name, { type: png.type });
    if (a.original && a.preview) URL.revokeObjectURL(a.preview); // drawn on twice: only the first picture is kept
    patch(key, { file, preview: URL.createObjectURL(file), thumb: undefined, id: undefined, status: "uploading", progress: 0, original: a.original ?? pictureOf(a) });
    /** Undone or removed meanwhile: this copy is nobody's any more. */
    const mine = (p: Partial<Attachment>) => { if (live.current.some((x) => x.key === key && x.file === file)) patch(key, p); };
    void makeThumb(file).then((thumb) => thumb && mine({ thumb }));
    const signal = begin(key);
    try {
      const token = (getSession() ?? (await loadSession().catch(() => null)))?.token ?? "";
      mine({ status: "done", progress: 100, ...(await uploadFile(file, { chat: true }, token, (progress) => mine({ progress }), { signal, onWaiting: (waiting) => mine({ waiting }) })) });
    } catch (e) {
      if (!live.current.some((x) => x.key === key && x.file === file)) return;
      undoDraw(key);
      setNotice(SAY().drawing((e as Error).message));
    }
  };

  return {
    /** The project the files go into. */
    rootId,
    items,
    notice,
    add,
    redraw: (key: string, png: Blob) => void redraw(key, png),
    undoDraw,
    remove: (key: string) => { halt(key); revokePreviews(live.current.filter((x) => x.key === key)); update((l) => l.filter((x) => x.key !== key)); },
    clear: () => { for (const key of [...stops.current.keys()]) halt(key); revokePreviews(live.current); update(() => []); setNotice(null); },
    /** The server no longer has these uploads: they stay in place, as pictures to add again. */
    expire: (ids: readonly string[]) => update((l) => l.map((a) => (a.id && ids.includes(a.id) ? { ...a, status: "error", error: SAY().expired, expiredId: a.id, id: undefined } : a))),
    /** Puts back the images of a send that failed (still staged), unless already there. Returns how many pictures were there before them. */
    restore: (images: readonly DraftImage[]): number => {
      const before = live.current.filter((a) => a.image).length;
      const fresh = restoredItems(live.current, images, () => `a${++count.current}`).slice(live.current.length); // outside the updater: keys are counted once
      update((l) => [...l, ...fresh]);
      return before;
    },
    /** Sending waits while any file is still going up. */
    uploading: items.some((a) => a.status === "uploading"),
    failed: items.some((a) => a.status === "error"),
  };
}
