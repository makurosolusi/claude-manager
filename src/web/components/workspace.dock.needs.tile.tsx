// "Needs you" in the Overview while Central's rail lists the questions: a small tile that leads there, so none is asked twice.
import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { ICONS } from "@/components/workspace.dock.icons.ts";
import { focusNeedsList } from "@/components/central.today.tsx";
import { dockCardDomId, DROP_RING, TILE_TITLE, TitleRow, WIDGET_SLOT, type CardReorder } from "@/components/workspace.dock.cards.tsx";
import { QuietControls } from "@/components/workspace.dock.menu.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { listed: (n: number) => `${n}, listed on the left` },
  { listed: (n) => `${fmtInt(n)}, ada di kiri` },
);

export function NeedsListedTile({ title, count, wide, menu, reorder }: { title: string; count: number; wide: boolean; menu?: ReactNode; reorder?: CardReorder }) {
  return (
    <div data-widget="needs" className={cn(WIDGET_SLOT, "@container/tile", wide && "col-span-full", reorder?.over && DROP_RING)} onDragOver={reorder?.onDragOver} onDrop={reorder?.onDrop}>
      <button type="button" id={dockCardDomId("needs")} onClick={focusNeedsList} className={cn("flex h-full min-h-14 w-full flex-col gap-0.5 rounded-lg bg-widget-head px-2.5 py-2 text-left hover:bg-widget-hover motion-safe:transition-colors", FOCUS)}>
        <span className={TILE_TITLE}>
          <ICONS.needs aria-hidden className="size-3.5 shrink-0" />
          <TitleRow title={title} />
        </span>
        <span className="flex w-full min-w-0 items-center gap-1">
          <span className={cn("min-w-0 flex-1 text-sm break-words", TONE_CLASSES.warning.text)}>{SAY().listed(count)}</span>
          <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        </span>
      </button>
      <QuietControls title={title} reorder={reorder} menu={menu} />
    </div>
  );
}
