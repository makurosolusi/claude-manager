import { ArrowRight } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { JUMP_LINK, unlink, type NoteCategory, type NoteItem } from "../../whatsnew/whatsnew.types.ts";
import { JumpLink, Markdown } from "@/components/claude.md.preview.tsx";
import { buttonVariants } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES, type ToneKey } from "@/lib/color.tokens.ts";
import { WHATSNEW_MEDIA } from "@/lib/whatsnew.client.ts";
import { CATEGORY_LABEL, headline, jumpLinks, plainTitle, tryHref, withoutClosingLink } from "@/lib/whatsnew.filter.ts";

const CATEGORY_TONE: Record<NoteCategory, ToneKey> = { new: "success", improved: "info", fixed: "neutral", breaking: "danger" };

const SAY = words(
  { openPicture: (alt: string) => `Open the picture for ${alt} full size`, tryIt: "Try it", tryNamed: (title: string) => `Try it: ${title}`, fresh: "New" },
  { openPicture: (alt) => `Buka gambar ${alt} dalam ukuran penuh`, tryIt: "Coba", tryNamed: (title) => `Coba: ${title}`, fresh: "Baru" },
);

/** The category chip: New, Improved, Fixed, or Breaking in red. */
export function CategoryChip({ category }: { category: NoteCategory }) {
  return (
    <span className={cn("inline-flex h-5 shrink-0 items-center rounded-sm border px-1.5 text-[11px] font-medium", TONE_CLASSES[CATEGORY_TONE[category]].badge)}>
      {CATEGORY_LABEL()[category]}
    </span>
  );
}

/** The mark of a change not seen before this visit. */
export function NewMark() {
  return (
    <span data-new className={cn("inline-flex shrink-0 items-center gap-1 text-[11px] font-medium", TONE_CLASSES.info.text)}>
      <span aria-hidden className="size-1.5 rounded-full bg-tone-info" />{SAY().fresh}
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

/** True when the rest of an item is nothing but jump links: they then belong in the title's sentence. */
const onlyLinks = (rest: string) => rest !== "" && !rest.replace(JUMP_LINK, "").replace(/[\s.,;:]/g, "");

/**
 * One change: title, its line (light markdown) with links inline, and an optional picture. `pinned` adds Try it, `chip`
 * the category (search results only: elsewhere the heading says it), `fresh` the New mark.
 */
export function WhatsnewItem({ item, pinned, chip, fresh }: { item: NoteItem; pinned?: boolean; chip?: boolean; fresh?: boolean }) {
  const href = pinned ? tryHref(item) : null;
  const tries = href !== null;
  const head = headline(item);
  const { full } = head;
  const inline = onlyLinks(head.rest);
  const title = href ? withoutClosingLink(head.title, href) : head.title;
  const rest = href ? withoutClosingLink(head.rest, href) : head.rest;
  // Try it already goes to the first link.
  const links = inline ? jumpLinks(item).slice(tries ? 1 : 0) : [];
  return (
    <li className={cn("flex min-w-0 flex-col gap-1.5", pinned && "rounded-lg border bg-card p-3")} data-item={item.id}>
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        {chip && <CategoryChip category={item.category} />}
        {fresh && <NewMark />}
        <div className="min-w-0 flex-1 basis-48 text-sm font-medium break-words">
          {full ? <Markdown text={title} jump /> : <Title text={title} />}
          {links.length > 0 && !/[.!?]$/.test(title) && "."}
          {links.map((l) => <span key={l.href}> <JumpLink href={l.href}>{l.label}</JumpLink></span>)}
        </div>
      </div>
      {rest && !inline && <div className="min-w-0 text-[13px] break-words text-muted-foreground"><Markdown text={rest} jump /></div>}
      {item.image && <NoteImage name={item.image} alt={plainTitle(item)} />}
      {tries && (
        <div className="flex">
          <TryIt item={item} />
        </div>
      )}
    </li>
  );
}
