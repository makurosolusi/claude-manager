import { ChevronRight } from "lucide-react";
import type { Release } from "../../whatsnew/whatsnew.types.ts";
import { WhatsnewItem } from "@/components/whatsnew.item.tsx";
import { CATEGORY_LABEL, groupByCategory, pinnedOf, releaseDate, releaseLabel } from "@/lib/whatsnew.filter.ts";

/** One version's card that folds open and shut: its pinned highlights (with Try it) on top, then the rest by category. */
export function WhatsnewRelease({ release, open }: { release: Release; open: boolean }) {
  const pinned = pinnedOf(release);
  const groups = groupByCategory(release);
  const label = releaseLabel(release);
  const date = releaseDate(release);
  const count = release.items.length;
  return (
    <details open={open} className="group rounded-xl border bg-card" data-release={release.version ?? "unreleased"}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-xl px-4 py-2 outline-hidden select-none hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
        <h2 className="font-mono text-sm font-semibold">{label}</h2>
        {date && <span className="text-xs text-muted-foreground">{date}</span>}
        <span className="ml-auto text-xs text-fg-subtle">{count} {count === 1 ? "change" : "changes"}</span>
      </summary>
      <div className="flex flex-col gap-4 border-t px-4 py-3">
        {pinned.length > 0 && (
          <section aria-label={`Highlights in ${label}`} className="flex flex-col gap-2">
            <h3 className="text-[11px] font-medium tracking-wide text-fg-subtle uppercase">Highlights</h3>
            <ul className="grid gap-2 md:grid-cols-3">{pinned.map((i) => <WhatsnewItem key={i.id} item={i} pinned />)}</ul>
          </section>
        )}
        {groups.map((g) => (
          <section key={g.category} aria-label={`${CATEGORY_LABEL[g.category]} in ${label}`} className="flex flex-col gap-2">
            <h3 className="text-[11px] font-medium tracking-wide text-fg-subtle uppercase">{CATEGORY_LABEL[g.category]}</h3>
            <ul className="flex flex-col gap-3">{g.items.map((i) => <WhatsnewItem key={i.id} item={i} />)}</ul>
          </section>
        ))}
      </div>
    </details>
  );
}
