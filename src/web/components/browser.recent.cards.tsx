import { useState } from "react";
import { RotateCcw, TriangleAlert } from "lucide-react";
import { thumbUrl } from "@/components/browser.history.timeline.tsx";
import { Panel } from "@/components/panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { SkeletonBar } from "@/components/ui/skeleton.tsx";
import type { RecentCard } from "@/lib/browser.judge.ts";
import { cn } from "@/lib/cn.ts";
import { fnv1a32, ROLE_CLASSES, TONE_CLASSES } from "@/lib/color.tokens.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { title: "Pick up where it stopped", all: "All history", more: "Show more", again: "Open again", loading: "Loading recent pages", failed: "Couldn't load recent pages.", retry: "Retry", steps: (name: string) => `Steps of ${name}` },
  { title: "Lanjutkan dari yang terakhir", all: "Semua riwayat", more: "Tampilkan lagi", again: "Buka lagi", loading: "Memuat halaman terakhir", failed: "Halaman terakhir tidak bisa dimuat.", retry: "Coba lagi", steps: (name) => `Langkah ${name}` },
);

const FIRST_CARDS = 4;
const MAX_CARDS = 8;

export interface RecentCardsProps {
  cards: readonly RecentCard[] | null | "failed";
  readOnly: boolean;
  busy: boolean;
  onOpen: (card: { profile: string; url: string }) => void;
  onRetry: () => void;
}

/** The site's first letter on a colour that stays the same for that site, for a page with no saved picture. */
function Letter({ name }: { name: string }) {
  const hue = ROLE_CLASSES[fnv1a32(name) % ROLE_CLASSES.length]!;
  return <span aria-hidden className={cn("flex size-10 shrink-0 items-center justify-center rounded-md text-base font-semibold", hue.badge)}>{(name.match(/[\p{L}\p{N}]/u)?.[0] ?? "?").toUpperCase()}</span>;
}

/** "You · 3h ago", and the result only when it did not simply complete. */
function Facts({ card }: { card: RecentCard }) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
      <span className="min-w-0 truncate">{[card.who, card.when].filter(Boolean).join(" · ")}</span>
      {card.outcome === "failed" ? (
        <span className={cn("inline-flex items-center gap-1 font-medium", TONE_CLASSES.warning.text)}><TriangleAlert aria-hidden className="size-3" />{card.outcomeText}</span>
      ) : card.outcome !== "done" && <span>{card.outcomeText}</span>}
    </span>
  );
}

/**
 * One place. With a saved picture: a picture card, a small row when narrow. Without one (never saved, or it does not load):
 * a compact row with the site's letter and "Open again" always shown.
 */
function Place({ card, readOnly, busy, onOpen }: { card: RecentCard } & Pick<RecentCardsProps, "readOnly" | "busy" | "onOpen">) {
  const [broken, setBroken] = useState(false);
  const pictured = !!card.thumb && !broken;
  return (
    <li className={cn("relative flex min-w-0 items-center gap-2", pictured ? "@sm:flex-col @sm:items-stretch @sm:gap-1" : "col-span-full")}>
      <a href={card.history} aria-label={SAY().steps(card.name)} className={cn("focus-ring flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md", pictured && "@sm:flex-col @sm:items-stretch @sm:gap-1")}>
        {pictured ? (
          <img src={thumbUrl(card.session, card.thumb)} alt="" loading="lazy" onError={() => setBroken(true)} className="aspect-[16/10] w-18 shrink-0 rounded-md bg-muted object-cover object-top @sm:w-full" />
        ) : <Letter name={card.name} />}
        <span className="flex min-w-0 flex-col">
          <span title={card.name} className="truncate text-sm font-medium">{card.name}</span>
          <Facts card={card} />
        </span>
      </a>
      {!readOnly && card.url && (
        <Button type="button" size="xs" variant={pictured ? "secondary" : "outline"} disabled={busy} onClick={() => onOpen({ profile: card.profile, url: card.url! })}
          className={cn("shrink-0 max-sm:min-h-11 pointer-coarse:min-h-11", pictured && "@sm:absolute @sm:top-1.5 @sm:right-1.5 @sm:pointer-fine:[li:not(:hover,:focus-within)>&]:opacity-0")}>{SAY().again}</Button>
      )}
    </li>
  );
}

/** The newest places: each links to its steps, "Open again" opens the page. Gone without history. */
export function RecentCards({ cards, readOnly, busy, onOpen, onRetry }: RecentCardsProps) {
  const [all, setAll] = useState(false);
  const t = SAY();
  if (Array.isArray(cards) && !cards.length) return null;
  const allHistory = <a href="#/browser?tab=history" className="focus-ring rounded-sm text-xs text-muted-foreground underline underline-offset-2 max-sm:flex max-sm:min-h-11 max-sm:items-center">{t.all}</a>;
  return (
    <div className="@container min-w-0">
      <Panel icon={RotateCcw} title={t.title}action={allHistory}>
        {cards === "failed" ? (
          <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">{t.failed}<Button size="xs" variant="outline" className="max-sm:min-h-11" onClick={onRetry}>{t.retry}</Button></p>
        ) : cards === null ? (
          <div role="status" aria-busy className="grid grid-cols-1 gap-3 @sm:grid-cols-2">
            <span className="sr-only">{t.loading}</span>
            {Array.from({ length: FIRST_CARDS }, (_, i) => <SkeletonBar key={i} className="h-11 w-full @sm:aspect-[16/10] @sm:h-auto" />)}
          </div>
        ) : (
          <>
            <ul className="grid grid-cols-1 gap-3 @sm:grid-cols-2 @3xl:grid-cols-4">
              {cards.slice(0, all ? MAX_CARDS : FIRST_CARDS).map((c) => <Place key={c.session} card={c} readOnly={readOnly} busy={busy} onOpen={onOpen} />)}
            </ul>
            {!all && cards.length > FIRST_CARDS && <Button type="button" size="sm" variant="ghost" className="-ml-3 self-start max-sm:min-h-11" onClick={() => setAll(true)}>{t.more}</Button>}
          </>
        )}
      </Panel>
    </div>
  );
}
