import { useState } from "react";
import { Globe } from "lucide-react";
import { thumbUrl } from "@/components/browser.history.timeline.tsx";
import { Panel } from "@/components/panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { SkeletonBar } from "@/components/ui/skeleton.tsx";
import type { RecentCard } from "@/lib/browser.judge.ts";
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

function Picture({ card }: { card: RecentCard }) {
  const [broken, setBroken] = useState(false);
  return (
    <span className="flex aspect-[16/10] w-full items-center justify-center overflow-hidden rounded-md border bg-muted text-muted-foreground">
      {broken ? <Globe aria-hidden className="size-6" /> : <img src={thumbUrl(card.session, card.thumb)} alt="" loading="lazy" onError={() => setBroken(true)} className="size-full object-cover object-top" />}
    </span>
  );
}

/** Picture cards of the newest places: the card opens its steps, "Open again" opens the page. Gone without history. */
export function RecentCards({ cards, readOnly, busy, onOpen, onRetry }: RecentCardsProps) {
  const [all, setAll] = useState(false);
  const t = SAY();
  if (Array.isArray(cards) && !cards.length) return null;
  const allHistory = <a href="#/browser?tab=history" className="focus-ring rounded-sm text-xs text-muted-foreground underline underline-offset-2 max-sm:flex max-sm:min-h-11 max-sm:items-center">{t.all}</a>;
  return (
    <div className="@container min-w-0">
      <Panel title={t.title} action={allHistory}>
        {cards === "failed" ? (
          <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">{t.failed}<Button size="xs" variant="outline" className="max-sm:min-h-11" onClick={onRetry}>{t.retry}</Button></p>
        ) : cards === null ? (
          <div role="status" aria-busy className="grid grid-cols-1 gap-3 @sm:grid-cols-2">
            <span className="sr-only">{t.loading}</span>
            {Array.from({ length: FIRST_CARDS }, (_, i) => <SkeletonBar key={i} className="aspect-[16/10] h-auto w-full" />)}
          </div>
        ) : (
          <>
            <ul className="grid grid-cols-1 gap-3 @sm:grid-cols-2 @3xl:grid-cols-4">
              {cards.slice(0, all ? MAX_CARDS : FIRST_CARDS).map((c) => (
                <li key={c.session} className="group relative flex min-w-0 flex-col gap-1">
                  <a href={c.history} aria-label={t.steps(c.name)} className="focus-ring flex min-w-0 flex-col gap-1 rounded-md">
                    <Picture card={c} />
                    <span title={c.name} className="truncate text-sm font-medium">{c.name}</span>
                    <span className="truncate text-xs text-muted-foreground">{[c.who, c.when, c.outcomeText].filter(Boolean).join(" · ")}</span>
                  </a>
                  {!readOnly && c.url && (
                    <Button type="button" size="xs" variant="secondary" disabled={busy} onClick={() => onOpen({ profile: c.profile, url: c.url! })}
                      className="absolute top-1.5 right-1.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100 max-sm:min-h-11 max-sm:opacity-100 pointer-coarse:min-h-11 pointer-coarse:opacity-100">{t.again}</Button>
                  )}
                </li>
              ))}
            </ul>
            {!all && cards.length > FIRST_CARDS && <Button type="button" size="sm" variant="ghost" className="self-start max-sm:min-h-11" onClick={() => setAll(true)}>{t.more}</Button>}
          </>
        )}
      </Panel>
    </div>
  );
}
