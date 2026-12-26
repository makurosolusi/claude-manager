// The controls over a card's title row: its search and grip on hover or focus, and one "⋯" menu. Touch always shows them.
import type { ReactNode } from "react";
import { ArrowDown, ArrowUp, Ellipsis, EyeOff, Maximize2, type LucideIcon } from "lucide-react";
import { expandButtonId } from "@/components/dock.expand.tsx";
import { MenuRows, type MenuAction } from "@/components/people.menu.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { dockCardDomId, openAndFocus, type CardAction, type CardReorder } from "@/components/workspace.dock.cards.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import type { DockCardId } from "@/lib/workspace.layout.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { actions: (title: string) => `Actions for ${title}`, expand: (title: string) => `Expand ${title}`, up: "Move up", down: "Move down", hide: "Hide" },
  { actions: (title) => `Aksi untuk ${title}`, expand: (title) => `Perbesar ${title}`, up: "Naikkan", down: "Turunkan", hide: "Sembunyikan" },
);

export interface ExpandChoice { title: string; open: () => void }

export const CONTROL_BTN = cn("inline-flex size-7 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground max-sm:size-11", FOCUS);
/** Shown while he is on the card, always for a finger, and while a tool in it is on. */
export const ON_HOVER = "opacity-0 motion-safe:transition-opacity group-hover/slot:opacity-100 group-focus-within/slot:opacity-100 pointer-coarse:opacity-100 has-[[aria-pressed=true]]:opacity-100";

function run(id: DockCardId, action: CardAction) {
  const card = document.getElementById(dockCardDomId(id));
  if (card instanceof HTMLDetailsElement) openAndFocus(card, action.focus);
}

/** `onHide` absent: the card cannot be hidden from here. */
export function CardMenu({ id, title, expand = [], reorder, action, onHide }: { id: DockCardId; title: string; expand?: readonly ExpandChoice[]; reorder?: CardReorder; action?: CardAction; onHide?: () => void }) {
  const t = SAY();
  const items: MenuAction[] = [
    ...expand.map((e) => ({ label: t.expand(e.title), icon: Maximize2, onClick: e.open })),
    ...(reorder ? [{ label: t.up, icon: ArrowUp, onClick: () => reorder.onMove(-1) }, { label: t.down, icon: ArrowDown, onClick: () => reorder.onMove(1) }] : []),
    ...(action ? [{ label: action.label, icon: (() => <>{action.icon}</>) as unknown as LucideIcon, onClick: () => run(id, action) }] : []),
    ...(onHide ? [{ label: t.hide, icon: EyeOff, onClick: onHide }] : []),
  ];
  if (!items.length) return null;
  return (
    <Popover label={t.actions(title)} align="end" trigger={(p) => (
      // With Expand in it, the button is where the focus returns when the large layer closes.
      <button {...p} type="button" id={expand.length ? expandButtonId(id) : undefined} aria-label={t.actions(title)} className={CONTROL_BTN}><Ellipsis aria-hidden className="size-3.5" /></button>
    )}>
      <MenuRows label={t.actions(title)} items={items} />
    </Popover>
  );
}

export const CardControls = ({ children }: { children: ReactNode }) => <div className="absolute top-1.5 right-1.5 flex items-center gap-1 max-sm:top-0 max-sm:right-0">{children}</div>;
