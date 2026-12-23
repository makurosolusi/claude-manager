import { useEffect, useRef, useState } from "react";
import { ImageOff, ImagePlus } from "lucide-react";
import { currentLang, words } from "../../lang/lang.ts";
import { fmtInt } from "@/lib/format.ts";
import { attachmentUrl, MISSING,SHA256_KEY, type AttachmentRef, type ImageFailure } from "../../attachments/attachments.types.ts";
import { pictureNumbers } from "../../attachments/picture.marks.ts";
import { Lightbox, LIGHTBOX_BTN } from "@/components/chat.lightbox.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { usePictureAgain, type OldPicture } from "@/lib/picture.again.ts";
import { deletedOf, imageKey, imagesChanged, markRestored, useDeletedMarks, useImagesVersion } from "@/lib/attachments.deleted.ts";
import { REOPEN_PARAM } from "@/lib/chat.reopen.ts";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { machineError } from "@/lib/machine.ts";
import { restoreImages } from "@/lib/storage.client.ts";
import { undoDelete } from "@/lib/workspace.chats.clean.ts";

const SAY = words(
  {
    loadFailed: "This image could not be loaded.", reload: "Restored. Reload the chat to see it.", label: (n: number) => `Image ${n}`, earlier: "Earlier image",
    again: "Use again", useAgain: (label: string) => `Use ${label} again`, notRestored: (why: string) => `Not restored: ${why}`, restore: "Restore", locate: "Locate its chat",
    until: (day: string) => `Until ${day}`, open: (label: string, badge: number | null) => `Open ${label}${badge !== null ? ` (image ${badge})` : ""}`, list: (n: number) => (n === 1 ? "1 image" : `${n} images`),
  },
  {
    loadFailed: "Gambar ini tidak bisa dimuat.", reload: "Sudah dipulihkan. Muat ulang chat untuk melihatnya.", label: (n) => `Gambar ${n}`, earlier: "Gambar sebelumnya",
    again: "Pakai lagi", useAgain: (label) => `Pakai ${label} lagi`, notRestored: (why) => `Belum dipulihkan: ${why}`, restore: "Pulihkan", locate: "Buka chatnya",
    until: (day) => `Sampai ${day}`, open: (label, badge) => `Buka ${label}${badge !== null ? ` (gambar ${badge})` : ""}`, list: (n) => `${fmtInt(n)} gambar`,
  },
);
/** Reason a placeholder gives when the image did not load and the server gave none. */
export const loadFailed = (): string => SAY().loadFailed;
const KB = 1024;
const MB = KB * KB;

/** "820 B", "34 KB", "2.4 MB"; empty when unknown. */
export const fmtBytes = (n?: number): string => (n === undefined ? "" : n < KB ? `${n} B` : n < MB ? `${Math.round(n / KB)} KB` : `${(n / MB).toFixed(1)} MB`);
/** The name the chat shows for an image: its file name, else its place in the message. */
export const imageLabel = (r: AttachmentRef, index: number): string => r.name ?? SAY().label(index + 1);
/** `imageLabel` by the image's number in its message; one carried from an earlier message has none. */
const numberedLabel = (r: AttachmentRef, n: number | null): string => (n === null ? r.name ?? SAY().earlier : imageLabel(r, n - 1));

/** The viewer's button that puts the shown picture into the message box; the box takes the focus, so the viewer closes. On a phone it stands under the other buttons, so those keep their one row. */
export function UseAgain({ picture, onUsed }: { picture: OldPicture; onUsed: () => void }) {
  const again = usePictureAgain();
  if (!again) return null;
  return <button type="button" className={cn(LIGHTBOX_BTN, "w-auto gap-1.5 px-2.5 text-sm max-sm:order-last max-sm:w-auto")} onClick={() => { onUsed(); again(picture); }}><ImagePlus aria-hidden className="size-4" />{SAY().again}</button>;
}

/** The images of a message a viewer can show, each with its place among all of them (`at`): never a deleted or missing one. */
export function viewableImages(images: readonly AttachmentRef[], owner: string | undefined, marks: ReturnType<typeof useDeletedMarks>) {
  const numbers = pictureNumbers(images);
  return images.flatMap((im, i) => (im.key && !deletedIn(im, i, owner, marks) && (!im.missing || im.deleted) ? [{ ...im, key: im.key, label: numberedLabel(im, numbers[i]!), at: i }] : []));
}
/** By the image's own index (a gap shifts positions), else its position for a transcript-only message. */
const deletedIn = (im: AttachmentRef, i: number, owner: string | undefined, marks: ReturnType<typeof useDeletedMarks>) =>
  deletedOf(im, owner === undefined ? undefined : marks.get(imageKey(owner, im.idx ?? i)));

/** A grey box with why the image is not shown: never a silent gap. */
export function ImagePlaceholder({ label, why, className }: { label: string; why: string; className?: string }) {
  return (
    <div role="img" aria-label={`${label}: ${why}`} className={cn("flex flex-col items-center justify-center gap-1 rounded-md border border-dashed bg-muted/40 p-2 text-center text-xs text-muted-foreground", className)}>
      <ImageOff aria-hidden className="size-5 shrink-0" />
      <span>{why}</span>
    </div>
  );
}

/** The server's answer for an image that failed to load (JSON `{ error, reason?, batch?, sessions? }`), else the generic one. */
export async function failReason(url: string): Promise<ImageFailure> {
  const res = await fetch(url, { cache: "no-store" });
  const body = (await res.json().catch(() => null)) as Partial<Record<keyof ImageFailure, unknown>> | null;
  if (typeof body?.error !== "string") return { error: loadFailed() };
  const sessions = Array.isArray(body.sessions) ? body.sessions.filter((s): s is string => typeof s === "string") : [];
  return { error: body.error, ...(body.reason === "trashed" ? { reason: "trashed" as const } : {}), ...(typeof body.batch === "string" ? { batch: body.batch } : {}), sessions };
}

/** Under a trashed image: Restore (the owner's write; it brings back the deleted chats with it, and Undo's sync reads them again). */
export function TrashedActions({ failure, onRestored }: { failure: ImageFailure; onRestored: (sessions: string[]) => void }) {
  const canWrite = useWriteMode() !== false;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const restore = (batch: string) => {
    setBusy(true);
    setError(null);
    undoDelete(batch).then((r) => { onRestored(r.sessions); imagesChanged(); }, (e: unknown) => setError(SAY().notRestored((e as Error).message))).finally(() => setBusy(false));
  };
  if (failure.reason !== "trashed" || !canWrite || !failure.batch) return null;
  return (
    <div className="flex flex-wrap gap-2 text-xs">
      <button type="button" disabled={busy} onClick={() => restore(failure.batch!)} className="underline disabled:opacity-60">{SAY().restore}</button>
      {error && <span role="alert" className="text-destructive">{error}</span>}
    </div>
  );
}

/**
 * Locate: the chat a restored image came back with, opened in Workspace (reopened as the sidebar reopens a past chat). Offered
 * only once it is restored: Delete forgets a chat, and chats in the trash have no page to open, so before Restore there is nothing real to point at.
 */
export const LocateLink = ({ session }: { session: string }) =>
  <a href={hashHref("/workspace", { chat: session, ...REOPEN_PARAM })} className="text-xs underline">{SAY().locate}</a>;

/** A restored image whose ref carries no key: it shows once the chat reads its history again. */
export const restoredReload = (): string => SAY().reload;
/** The small preview for a stored image; a transcript image has none. */
export const thumbUrl = (key: string): string => attachmentUrl(key, SHA256_KEY.test(key) ? "thumb" : undefined);

/** Under a deleted image: until when it can come back, and Restore (the owner's write, hidden on a read-only dashboard). */
export function DeletedActions({ deleted, onRestored }: { deleted: NonNullable<AttachmentRef["deleted"]>; onRestored: () => void }) {
  const canWrite = useWriteMode() === true;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!canWrite) return null;
  const restore = () => {
    setBusy(true);
    setError(null);
    restoreImages(deleted.batch).then(onRestored, (e: unknown) => setError(SAY().notRestored(machineError(e)))).finally(() => setBusy(false));
  };
  return (
    <div className="flex flex-col gap-0.5 text-xs">
      <button type="button" disabled={busy} onClick={restore} className="w-fit underline disabled:opacity-60">{SAY().restore}</button>
      <span className="text-muted-foreground">{SAY().until(fmtDay(deleted.until))}</span>
      {error && <span role="alert" className="text-destructive">{error}</span>}
    </div>
  );
}

const fmtDay = (ms: number): string => new Date(ms).toLocaleDateString(currentLang() === "id" ? "id-ID" : undefined, { day: "numeric", month: "short", year: "numeric" });

interface ThumbProps {
  image: AttachmentRef; label: string; onOpen: () => void;
  /** The number shown on it, if any. */
  badge: number | null;
  /** Set when the image shows as deleted. */
  deleted: AttachmentRef["deleted"] | null;
  /** Called after Restore brought it back. */
  onRestored: (batch: string) => void;
}

/** One thumbnail: a skeleton while it loads, the placeholder (with the reason) when it cannot. */
function Thumb({ image, label, badge, onOpen, deleted: marked, onRestored }: ThumbProps) {
  // Restored here: an image with no owner has no store key to clear.
  const [undone, setUndone] = useState(false);
  const deleted = undone ? null : marked;
  const [state, setState] = useState<"loading" | "ok" | "error">("loading");
  const [failure, setFailure] = useState<ImageFailure>(() => ({ error: loadFailed() }));
  const [attempt, setAttempt] = useState(0);
  const caption = [label, fmtBytes(image.size)].filter(Boolean).join(" · ");
  // A ref the server sent as deleted that this tab restored: it shows from its key, else it needs a fresh read.
  const why = deleted ? MISSING.deleted
    : image.deleted ? (!image.key ? restoredReload(): state === "error" ? failure.error : null)
    : image.missing ?? (!image.key || state === "error" ? failure.error : null);
  const failed = () => {
    setState("error");
    failReason(attachmentUrl(image.key!)).then(setFailure, (e: unknown) => console.warn(`${label}: no reason from the server: ${(e as Error).message}`));
  };
  const [restoredTo, setRestoredTo] = useState<string>();
  const reload = () => { setFailure({ error: loadFailed() }); setState("loading"); setAttempt((n) => n + 1); };
  // A restore elsewhere on the page (another thumbnail of the same file, Undo): a failed image tries again.
  const version = useImagesVersion();
  const seen = useRef(version);
  useEffect(() => {
    if (seen.current === version) return;
    seen.current = version;
    if (state === "error") reload();
  }, [version]);
  const retry = (sessions: string[]) => { setRestoredTo(sessions[0]); reload(); };
  const again = usePictureAgain();
  return (
    <figure className="group/thumb relative flex w-28 flex-col gap-1 max-sm:w-24">
      {/* With a mouse only: on touch the picture opens, and Use again is in the viewer. */}
      {again && !why && <button type="button" aria-label={SAY().useAgain(label)} title={SAY().again}onClick={() => again({ key: image.key!, mime: image.mime, name: image.name })}
        className="absolute top-1 right-1 z-10 hidden size-7 items-center justify-center rounded-md border bg-background text-foreground opacity-0 outline-hidden group-focus-within/thumb:opacity-100 group-hover/thumb:opacity-100 hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring [@media(hover:hover)]:inline-flex"><ImagePlus aria-hidden className="size-4" /></button>}
      {badge !== null && <span aria-hidden className="pointer-events-none absolute top-1 left-1 z-10 inline-flex h-5 min-w-5 items-center justify-center rounded-sm border bg-background px-1 text-xs font-semibold text-foreground tabular-nums">{badge}</span>}
      {why ? <ImagePlaceholder label={label} why={why} className="size-28 max-sm:size-24" /> : (
        <button type="button" onClick={onOpen} aria-label={SAY().open(label, image.name ? badge : null)}className="relative block size-28 overflow-hidden rounded-md border bg-muted outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-24">
          {state === "loading" && <span aria-hidden data-testid="image-skeleton" className="absolute inset-0 animate-pulse bg-muted-foreground/15" />}
          <img key={attempt} src={thumbUrl(image.key!)} alt={label} loading="lazy" decoding="async" onLoad={() => setState("ok")} onError={failed}
            className={cn("size-full object-cover motion-safe:transition-opacity", state !== "ok" && "opacity-0")} />
        </button>
      )}
      {deleted && <DeletedActions deleted={deleted} onRestored={() => { setUndone(true); onRestored(deleted.batch); reload(); }} />}
      {!deleted && !image.missing && state === "error" && <TrashedActions failure={failure} onRestored={retry} />}
      {restoredTo && <LocateLink session={restoredTo} />}
      <figcaption className="truncate text-left text-xs text-muted-foreground" title={caption}>{caption}</figcaption>
    </figure>
  );
}

/**
 * A message's or a tool result's images: thumbnails with name and size; a click opens the lightbox on the viewable ones (never a
 * deleted one). `owner` is the message uuid or tool call id, which names each image (`owner:index`) for Delete and Restore.
 * `numbered`: several images show the number their marks use ("[Image 2]").
 */
export function ImageGrid({ images, align = "start", owner, numbered = false }: { images: readonly AttachmentRef[]; align?: "start" | "end"; owner?: string; numbered?: boolean }) {
  const [open, setOpen] = useState<number | null>(null);
  const marks = useDeletedMarks();
  const numbers = pictureNumbers(images);
  const viewable = viewableImages(images, owner, marks);
  // A Restore brings back every image of its batch on screen, including the ones the server sent as deleted.
  const restored = (batch: string) => markRestored(batch, owner === undefined ? [] : images.flatMap((im, i) => (im.deleted?.batch === batch ? [imageKey(owner, im.idx ?? i)] : [])));
  return (
    <>
      <ul aria-label={SAY().list(images.length)}className={cn("flex flex-wrap gap-2", align === "end" && "justify-end")}>
        {images.map((im, i) => <li key={`${im.key ?? "x"}:${i}`}><Thumb image={im} label={numberedLabel(im, numbers[i]!)} badge={numbered && images.length > 1 ? numbers[i]! : null} deleted={deletedIn(im, i, owner, marks) ?? null} onRestored={restored} onOpen={() => setOpen(viewable.findIndex((v) => v.at === i))} /></li>)}
      </ul>
      {open !== null && open >= 0 && <Lightbox images={viewable} start={open} onClose={() => setOpen(null)} actions={(_, i) => viewable[i] && <UseAgain picture={viewable[i]} onUsed={() => setOpen(null)} />} />}
    </>
  );
}
