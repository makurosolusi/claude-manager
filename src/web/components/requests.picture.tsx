// His picture on a request's row: small, a click opens all of the row's pictures in the viewer. It stands beside the row's button,
// never inside it.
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

export function RequestThumb({ pictures, name }: { pictures: NonNullable<RequestRow["pictures"]>; name: string }) {
  const t = REQUEST_WORDS();
  const marks = useDeletedMarks();
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState<{ key: string; text: string } | null>(null);
  // One picture at a time: each has its own message, which names it for the deleted marks.
  const found = pictures.items.flatMap((p) => viewableImages([p], p.uuid, marks).map((v) => ({ ...v, id: `${p.uuid}:${p.idx}` })));
  const first = found[0];
  if (!first) return null;
  // The row carries only the first few; those deleted since it was read no longer count.
  const total = pictures.total - (pictures.items.length - found.length);
  const images = found.map((v, i) => ({ ...v, label: v.name ?? t.picture(i + 1, total, name) }));
  const label = t.picture(1, total, name);
  const failed = () => {
    const key = first.key;
    setWhy({ key, text: loadFailed() });
    failReason(attachmentUrl(key)).then(
      (f) => { if (f.reason === "deleted") setWhy({ key, text: t.pictureDeleted }); },
      (e: unknown) => console.warn(`request picture ${first.id}: no reason from the server: ${(e as Error).message}`),
    );
  };
  const broken = why?.key === first.key ? why.text : null;
  return (
    <>
      {/* Focused by hand: the viewer gives focus back to it, and not every browser focuses a clicked button. */}
      <button type="button" aria-label={label} title={broken ?? undefined} onClick={(e) => { e.currentTarget.focus(); setOpen(true); }}
        className={cn("flex size-9 cursor-zoom-in rounded-md bg-muted-foreground/25 p-0.5 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring", TAP)}>
        <span className="flex size-full items-center justify-center overflow-hidden rounded-sm bg-muted">
          {broken
            ? <ImageOff role="img" aria-label={broken} className="size-4 text-muted-foreground" />
            : <img src={thumbUrl(first.key)} alt={label} width={32} height={32} loading="lazy" decoding="async" onError={failed} className="size-full object-cover" />}
        </span>
        {total > 1 && <span aria-hidden className="absolute -right-0.5 -bottom-0.5 rounded-sm bg-background px-0.5 text-xs leading-4 font-semibold text-foreground tabular-nums">+{total - 1}</span>}
      </button>
      {open && <Lightbox images={images} start={0} onClose={() => setOpen(false)} />}
    </>
  );
}
