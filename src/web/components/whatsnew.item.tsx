import { ArrowRight } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { JUMP_LINK, unlink, type NoteCategory, type NoteItem } from "../../whatsnew/whatsnew.types.ts";
import { JumpLink, Markdown } from "@/components/claude.md.preview.tsx";
import { buttonVariants } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES, type ToneKey } from "@/lib/color.tokens.ts";
import { WHATSNEW_MEDIA } from "@/lib/whatsnew.client.ts";
import { CATEGORY_LABEL, tryHref } from "@/lib/whatsnew.filter.ts";

const CATEGORY_TONE: Record<NoteCategory, ToneKey> = { new: "success", improved: "info", fixed: "neutral", breaking: "danger" };

const SAY = words(
  { openPicture: (alt: string) => `Open the picture for ${alt} full size`, tryIt: "Try it", tryNamed: (title: string) => `Try it: ${title}` },
  { openPicture: (alt) => `Buka gambar ${alt} dalam ukuran penuh`, tryIt: "Coba", tryNamed: (title) => `Coba: ${title}` },
);

/** The category chip: New, Improved, Fixed, or Breaking in red. */
export function CategoryChip({ category }: { category: NoteCategory }) {
  return (
    <span className={cn("inline-flex h-5 shrink-0 items-center rounded-sm border px-1.5 text-[11px] font-medium", TONE_CLASSES[CATEGORY_TONE[category]].badge)}>
      {CATEGORY_LABEL()[category]}
    </span>
  );
}

/** An item's small screenshot, loaded lazily; a click opens it full size. */
function NoteImage({ name, alt }: { name: string; alt: string }) {
  const src = `${WHATSNEW_MEDIA}${encodeURIComponent(name)}`;
  return (
    <a href={src} target="_blank" rel="noopener" className="block w-fit max-w-full" aria-label={SAY().openPicture(alt)}>
      <img src={src} alt={alt} loading="lazy" className="max-h-60 max-w-full rounded-md border" />
    </a>
  );
}

/** Try it: goes to the item's first jump link; not rendered when the item has none. */
export function TryIt({ item }: { item: NoteItem }) {
  const href = tryHref(item);
  if (!href) return null;
  const t = SAY();
  return (
    <a href={href} className={buttonVariants({ size: "sm" })} aria-label={t.tryNamed(unlink(item.title))}>
      {t.tryIt} <ArrowRight aria-hidden />
    </a>
  );
}

/** The title with each jump link where it was written; the split yields words, then (label, href, words) per link. */
function Title({ text }: { text: string }) {
  const parts = text.split(JUMP_LINK);
  return <>{parts.map((p, i) => (i % 3 === 1 ? <JumpLink key={i} href={parts[i + 1]!}>{p}</JumpLink> : i % 3 === 0 ? p : null))}</>;
}

/** One change: chip, title, body (light markdown) with its links inline, and an optional picture. `pinned` adds Try it. */
export function WhatsnewItem({ item, pinned }: { item: NoteItem; pinned?: boolean }) {
  const tries = !!pinned && tryHref(item) !== null;
  return (
    <li className={cn("flex flex-col gap-1.5", pinned && "rounded-lg border bg-card p-3")} data-item={item.id}>
      <div className="flex min-w-0 items-start gap-2">
        <CategoryChip category={item.category} />
        <span className="min-w-0 text-sm font-medium break-words"><Title text={item.title} /></span>
      </div>
      {item.body && <div className="min-w-0 text-[13px] break-words text-muted-foreground"><Markdown text={item.body} jump /></div>}
      {item.image && <NoteImage name={item.image} alt={unlink(item.title)} />}
      {tries && (
        <div className="flex">
          <TryIt item={item} />
        </div>
      )}
    </li>
  );
}
