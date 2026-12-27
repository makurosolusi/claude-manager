// The controls over a card's title row: its search, the grip and one "⋯" menu. What hides until hover or focus, touch always shows.
import type { ReactNode } from "react";
import { ArrowDown, ArrowUp, Ellipsis, EyeOff, Maximize2, type LucideIcon } from "lucide-react";
import { expandButtonId } from "@/components/dock.expand.tsx";
import { MenuRows, type MenuAction } from "@/components/people.menu.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { dockCardDomId, openAndFocus, ReorderHandle, type CardAction, type CardReorder } from "@/components/workspace.dock.cards.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import type { DockCardId } from "@/lib/workspace.layout.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { actions: (title: string) => `Actions for ${title}`, expand: (title: string) => `Expand ${title}`, up: "Move up", down: "Move down", hide: "Hide" },
  { actions: (title) => `Aksi untuk ${title}`, expand: (title) => `Perbesar ${title}`, up: "Naikkan", down: "Turunkan", hide: "Sembunyikan" },
);

export const CONTROL_BTN = cn("inline-flex size-7 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground max-sm:size-11", FOCUS);
/** Shown while he is on the card, always for a finger, and while a tool in it is on. */
export const ON_HOVER = "opacity-0 motion-safe:transition-opacity group-hover/slot:opacity-100 group-focus-within/slot:opacity-100 pointer-coarse:opacity-100 has-[[aria-pressed=true]]:opacity-100";
/** `ON_HOVER` only in a column too narrow for the title beside the buttons. */
export const NARROW_ON_HOVER = "@max-[15rem]:opacity-0 motion-safe:transition-opacity @max-[15rem]:group-hover/slot:opacity-100 @max-[15rem]:group-focus-within/slot:opacity-100 @max-[15rem]:pointer-coarse:opacity-100 @max-[15rem]:has-[[aria-pressed=true]]:opacity-100";

function run(id: DockCardId, action: CardAction) {
  const card = document.getElementById(dockCardDomId(id));
  if (card instanceof HTMLDetailsElement) openAndFocus(card, action.focus);
}

/** `onHide` absent: the card cannot be hidden from here. */
export function CardMenu({ id, title, onExpand, reorder, action, onHide }: { id: DockCardId; title: string; onExpand?: () => void; reorder?: CardReorder; action?: CardAction; onHide?: () => void }) {
  const t = SAY();
  const items: MenuAction[] = [
    ...(onExpand ? [{ label: t.expand(title), icon: Maximize2, onClick: onExpand }] : []),
    ...(reorder && !reorder.first ? [{ label: t.up, icon: ArrowUp, onClick: () => reorder.onMove(-1) }] : []),
    ...(reorder && !reorder.last ? [{ label: t.down, icon: ArrowDown, onClick: () => reorder.onMove(1) }] : []),
    ...(action ? [{ label: action.label, icon: (() => <>{action.icon}</>) as unknown as LucideIcon, onClick: () => run(id, action) }] : []),
    ...(onHide ? [{ label: t.hide, icon: EyeOff, onClick: onHide }] : []),
  ];
  if (!items.length) return null;
  return (
    <Popover label={t.actions(title)} align="end" trigger={(p) => (
      // With Expand in it, the button is where the focus returns when the large layer closes.
      <button {...p} type="button" id={onExpand ? expandButtonId(id) : undefined} aria-label={t.actions(title)} className={CONTROL_BTN}><Ellipsis aria-hidden className="size-3.5" /></button>
    )}>
      <MenuRows label={t.actions(title)} items={items} />
    </Popover>
  );
}

export const CardControls = ({ children }: { children: ReactNode }) => <div className="absolute top-1.5 right-1.5 flex items-center gap-1 max-sm:top-0 max-sm:right-0">{children}</div>;

/** The grip of a closed small card: muted while nobody is on it, so he sees it can be moved; hidden until then only in a tile under 170px, where the title needs the room. */
const GRIP_SHOWN = "opacity-60 motion-safe:transition-opacity group-hover/slot:opacity-100 group-focus-within/slot:opacity-100 pointer-coarse:opacity-100 @max-[170px]/tile:opacity-0 @max-[170px]/tile:group-hover/slot:opacity-100 @max-[170px]/tile:group-focus-within/slot:opacity-100 @max-[170px]/tile:pointer-coarse:opacity-100";

/** A closed small card's buttons: its grip, and "⋯" while he is on it. A phone has no room for the grip: "⋯" moves it there. */
export const QuietControls = ({ title, reorder, menu }: { title: string; reorder?: CardReorder; menu?: ReactNode }) => (
  <CardControls>
    {/* A slim grip, side by side with "⋯": the tile's title keeps its room. */}
    <span className="flex items-center">
      {reorder && <span className={cn("inline-flex max-sm:hidden [&>button]:w-5", GRIP_SHOWN)}><ReorderHandle title={title} r={reorder} /></span>}
      <span className={cn("inline-flex", ON_HOVER)}>{menu}</span>
    </span>
  </CardControls>
);
