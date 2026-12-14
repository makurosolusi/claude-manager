import { useState } from "react";
import { ImageOff } from "lucide-react";
import { attachmentUrl, type AttachmentRef } from "../../attachments/attachments.types.ts";
import { Lightbox } from "@/components/chat.lightbox.tsx";
import { cn } from "@/lib/cn.ts";

/** Reason a placeholder gives when the image did not load and the server gave none. */
export const LOAD_FAILED = "This image could not be loaded.";
const KB = 1024;
const MB = KB * KB;

/** "820 B", "34 KB", "2.4 MB"; empty when unknown. */
export const fmtBytes = (n?: number): string => (n === undefined ? "" : n < KB ? `${n} B` : n < MB ? `${Math.round(n / KB)} KB` : `${(n / MB).toFixed(1)} MB`);
/** The name the chat shows for an image: its file name, else its place in the message. */
export const imageLabel = (r: AttachmentRef, index: number): string => r.name ?? `Image ${index + 1}`;
const caption = (r: AttachmentRef, index: number) => [imageLabel(r, index), fmtBytes(r.size)].filter(Boolean).join(" · ");

/** A grey box with why the image is not shown: never a silent gap. */
export function ImagePlaceholder({ label, why, className }: { label: string; why: string; className?: string }) {
  return (
    <div role="img" aria-label={`${label}: ${why}`} className={cn("flex flex-col items-center justify-center gap-1 rounded-md border border-dashed bg-muted/40 p-2 text-center text-xs text-muted-foreground", className)}>
      <ImageOff aria-hidden className="size-5 shrink-0" />
      <span>{why}</span>
    </div>
  );
}

/** The server's reason for an image that failed to load (it answers JSON `{ error }`), else the generic one. */
export async function failReason(url: string): Promise<string> {
  const res = await fetch(url, { cache: "no-store" });
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === "string" ? body.error : LOAD_FAILED;
}

/** One thumbnail: a skeleton while it loads, the placeholder (with the reason) when it cannot. */
function Thumb({ image, index, onOpen }: { image: AttachmentRef; index: number; onOpen: () => void }) {
  const [state, setState] = useState<"loading" | "ok" | "error">("loading");
  const [reason, setReason] = useState<string>(LOAD_FAILED);
  const label = imageLabel(image, index);
  const why = image.missing ?? (!image.key || state === "error" ? reason : null);
  const failed = () => {
    setState("error");
    failReason(attachmentUrl(image.key!)).then(setReason, (e: unknown) => console.warn(`image ${index + 1}: no reason from the server: ${(e as Error).message}`));
  };
  return (
    <figure className="flex w-28 flex-col gap-1 max-sm:w-24">
      {why ? <ImagePlaceholder label={label} why={why} className="size-28 max-sm:size-24" /> : (
        <button type="button" onClick={onOpen} aria-label={`Open ${label}`} className="relative block size-28 overflow-hidden rounded-md border bg-muted outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-24">
          {state === "loading" && <span aria-hidden data-testid="image-skeleton" className="absolute inset-0 animate-pulse bg-muted-foreground/15" />}
          <img src={attachmentUrl(image.key!)} alt={label} loading="lazy" decoding="async" onLoad={() => setState("ok")} onError={failed}
            className={cn("size-full object-cover motion-safe:transition-opacity", state !== "ok" && "opacity-0")} />
        </button>
      )}
      <figcaption className="truncate text-left text-xs text-muted-foreground" title={caption(image, index)}>{caption(image, index)}</figcaption>
    </figure>
  );
}

/** A message's or a tool result's images: thumbnails with name and size; a click opens the lightbox on the viewable ones. */
export function ImageGrid({ images, align = "start" }: { images: readonly AttachmentRef[]; align?: "start" | "end" }) {
  const [open, setOpen] = useState<number | null>(null);
  const viewable = images.flatMap((im, i) => (im.key && !im.missing ? [{ ...im, key: im.key, label: imageLabel(im, i), at: i }] : []));
  return (
    <>
      <ul aria-label={images.length === 1 ? "1 image" : `${images.length} images`} className={cn("flex flex-wrap gap-2", align === "end" && "justify-end")}>
        {images.map((im, i) => <li key={`${im.key ?? "x"}:${i}`}><Thumb image={im} index={i} onOpen={() => setOpen(viewable.findIndex((v) => v.at === i))} /></li>)}
      </ul>
      {open !== null && open >= 0 && <Lightbox images={viewable} start={open} onClose={() => setOpen(null)} />}
    </>
  );
}
