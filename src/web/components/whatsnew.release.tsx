import { useState } from "react";
import { ArrowUp, ChevronRight, Circle, Plus, Sparkles, Wrench, type LucideIcon } from "lucide-react";
import { words } from "../../lang/lang.ts";
import type { NoteItem, Release, WhatsnewSeen } from "../../whatsnew/whatsnew.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { NewMark, WhatsnewItem } from "@/components/whatsnew.item.tsx";
import { cn } from "@/lib/cn.ts";
import { CATEGORY_LABEL, GROUP_LINES, groupByCategory, isNewItem, pinnedOf, plainTitle, releaseDate, releaseLabel } from "@/lib/whatsnew.filter.ts";

const SAY = words(
  {
    changes: (n: number) => `${n} ${n === 1 ? "change" : "changes"}`, highlights: "Highlights", highlightsIn: (label: string) => `Highlights in ${label}`,
    groupIn: (group: string, label: string) => `${group} in ${label}`, showAll: (n: number) => `Show all ${n}`, showFewer: "Show fewer",
  },
  {
    changes: (n) => `${n} perubahan`, highlights: "Sorotan", highlightsIn: (label) => `Sorotan di ${label}`,
    groupIn: (group, label) => `${group} di ${label}`, showAll: (n) => `Tampilkan semua ${n}`, showFewer: "Ringkas",
  },
);

const HIGHLIGHT_COLS = ["", "", "md:grid-cols-2", "md:grid-cols-3"];
/** A category without its own picture gets a plain circle. */
const CATEGORY_ICON: Partial<Record<string, LucideIcon>> = { new: Plus, improved: ArrowUp, fixed: Wrench };
const CATEGORY_HEADING = "flex items-center gap-1.5 text-[11px] font-medium tracking-wide text-fg-subtle uppercase";

/** A group's lines: the first GROUP_LINES until `all`, with the button that opens and folds the rest. */
export function GroupLines({ items, all, onToggle, isFresh }: { items: NoteItem[]; all: boolean; onToggle: () => void; isFresh: (i: NoteItem) => boolean }) {
  const t = SAY();
  return (
    <>
      <ul className="flex flex-col gap-3">{(all ? items : items.slice(0, GROUP_LINES)).map((i) => <WhatsnewItem key={i.id} item={i} fresh={isFresh(i)} />)}</ul>
      {items.length > GROUP_LINES && (
        // Pulled out by its own padding, so its text starts where the lines above do.
        <Button type="button" variant="ghost" size="sm" className="-ml-3 self-start" aria-expanded={all} onClick={onToggle}>
          {all ? t.showFewer : t.showAll(items.length)}
        </Button>
      )}
    </>
  );
}

function Group({ items, isFresh }: { items: NoteItem[]; isFresh: (i: NoteItem) => boolean }) {
  const [all, setAll] = useState(false);
  return <GroupLines items={items} all={all} onToggle={() => setAll((a) => !a)} isFresh={isFresh} />;
}

/**
 * One version's card that folds open and shut: highlights (with Try it) side by side, then each category's first lines.
 * Folded, it says the date, the count and its first highlight. `flat` (search results) lists every match with its
 * category chip instead.
 */
export function WhatsnewRelease({ release, open, seen, flat }: { release: Release; open: boolean; seen: WhatsnewSeen; flat?: boolean }) {
  const pinned = pinnedOf(release);
  const label = releaseLabel(release);
  const date = releaseDate(release);
  const first = pinned[0];
  const isFresh = (i: NoteItem) => isNewItem(release, i, seen);
  const t = SAY();
  const category = CATEGORY_LABEL();
  return (
    <details open={open} className="group rounded-xl bg-card" data-release={release.version ?? "unreleased"}>
      <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 rounded-xl px-4 py-2 outline-hidden select-none hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none" />
        <h2 className="font-mono text-sm font-semibold">{label}</h2>
        {date && <span className="text-xs text-muted-foreground">{date}</span>}
        {release.items.some(isFresh) && <NewMark />}
        <span className="ml-auto text-xs text-fg-subtle">{t.changes(release.items.length)}</span>
        {first && <span data-first className="min-w-0 basis-full pl-6 text-[13px] break-words text-muted-foreground group-open:hidden">{plainTitle(first)}</span>}
      </summary>
      <div className="flex flex-col gap-4 border-t px-4 py-3">
        {flat ? (
          <ul className="flex flex-col gap-3">{release.items.map((i) => <WhatsnewItem key={i.id} item={i} chip fresh={isFresh(i)} />)}</ul>
        ) : (
          <>
            {pinned.length > 0 && (
              <section aria-label={t.highlightsIn(label)} className="flex flex-col gap-2">
                <h3 className={CATEGORY_HEADING}><Sparkles aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{t.highlights}</h3>
                <ul className={cn("grid gap-2", HIGHLIGHT_COLS[pinned.length])}>{pinned.map((i) => <WhatsnewItem key={i.id} item={i} pinned fresh={isFresh(i)} />)}</ul>
              </section>
            )}
            {groupByCategory(release).map((g) => {
              const Icon = CATEGORY_ICON[g.category] ?? Circle;
              return (
                <section key={g.category} aria-label={t.groupIn(category[g.category], label)} className="flex flex-col gap-2">
                  <h3 className={CATEGORY_HEADING}><Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{category[g.category]}</h3>
                  <Group items={g.items} isFresh={isFresh} />
                </section>
              );
            })}
          </>
        )}
      </div>
    </details>
  );
}
