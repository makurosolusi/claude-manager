// His pictures on a request's row: up to three, big enough to know the request by; a click opens the viewer at that picture. They stand
// beside the row's button, never inside it. In the wide layout (from 54rem, as smart.row.tsx) they are smaller and at most two.
import { useState } from "react";
import { ImageOff } from "lucide-react";
import { attachmentUrl } from "../../attachments/attachments.types.ts";
import type { RequestRow } from "../../tasks/requests.types.ts";
import { TAP } from "@/components/card.actions.tsx";
import { failReason, loadFailed, thumbUrl, viewableImages } from "@/components/chat.images.tsx";
import { Lightbox } from "@/components/chat.lightbox.tsx";
import { useDeletedMarks } from "@/lib/attachments.deleted.ts";
import { cn } from "@/lib/cn.ts";
import { REQUEST_WORDS } from "@/lib/requests.words.ts";

const SHOWN = 3;
const SHOWN_WIDE = 2;

/** "+N" on the last one shown, on a dim layer: white keeps 4.5:1 even over a white picture. */
const More = ({ n, className }: { n: number; className?: string }) => (
  <span aria-hidden className={cn("absolute inset-0 flex items-center justify-center bg-black/65 text-sm font-semibold text-white tabular-nums", className)}>+{n}</span>
);

export function RequestThumb({ pictures, name }: { pictures: NonNullable<RequestRow["pictures"]>; name: string }) {
  const t = REQUEST_WORDS();
  const marks = useDeletedMarks();
  const [open, setOpen] = useState<number | null>(null);
  const [why, setWhy] = useState<Record<string, string>>({});
  // One picture at a time: each has its own message, which names it for the deleted marks.
  const found = pictures.items.flatMap((p) => viewableImages([p], p.uuid, marks).map((v) => ({ ...v, id: `${p.uuid}:${p.idx}` })));
  if (found.length === 0) return null;
  // The row carries only the first few; those deleted since it was read no longer count.
  const total = pictures.total - (pictures.items.length - found.length);
  const images = found.map((v, i) => ({ ...v, label: v.name ?? t.picture(i + 1, total, name) }));
  const shown = found.slice(0, SHOWN);
  const shownWide = Math.min(shown.length, SHOWN_WIDE);
  const failed = (key: string, id: string) => {
    const say = (text: string) => setWhy((w) => ({ ...w, [key]: text }));
    say(loadFailed());
    failReason(attachmentUrl(key)).then(
      (f) => { if (f.reason === "deleted") say(t.pictureDeleted); },
      (e: unknown) => console.warn(`request picture ${id}: no reason from the server: ${(e as Error).message}`),
    );
  };
  return (
    <>
      {shown.map((p, i) => {
        const broken = why[p.key];
        return (
          // Focused by hand: the viewer gives focus back to it, and not every browser focuses a clicked button.
          <button key={p.id} type="button" aria-label={t.enlargePicture(i + 1, total, name)} title={broken} onClick={(e) => { e.currentTarget.focus(); setOpen(i); }}
            className={cn("flex h-11 w-16 shrink-0 cursor-zoom-in rounded-md focus-ring @[54rem]:h-8 @[54rem]:w-12", i >= SHOWN_WIDE && "@[54rem]:hidden", TAP)}>
            <span className="relative flex size-full items-center justify-center overflow-hidden rounded-md bg-muted">
              {broken
                ? <ImageOff role="img" aria-label={broken} className="size-4 text-muted-foreground" />
                : <img src={thumbUrl(p.key)} alt={t.picture(i + 1, total, name)} width={64} height={44} loading="lazy" decoding="async" onError={() => failed(p.key, p.id)} className="size-full object-cover object-top" />}
              <span aria-hidden className="absolute inset-0 rounded-md ring-1 ring-foreground/15 ring-inset" />
              {i === shown.length - 1 && total > shown.length && <More n={total - shown.length} className="@[54rem]:hidden" />}
              {i === shownWide - 1 && total > shownWide && <More n={total - shownWide} className="hidden @[54rem]:flex" />}
            </span>
          </button>
        );
      })}
      {open !== null && <Lightbox images={images} start={open} onClose={() => setOpen(null)} />}
    </>
  );
}
