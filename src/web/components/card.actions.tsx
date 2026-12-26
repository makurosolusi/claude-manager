// The one line of actions of an item in a dock card: the main action, Ask, and the rest under "⋯". Presentational only.
import type { MouseEvent, ReactNode, Ref } from "react";
import { MessageCircleQuestion, MoreHorizontal } from "lucide-react";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { MENU_ITEM } from "@/components/reminder.snooze.menu.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";

/**
 * A small button on a phone or a touch screen: it looks as small as with a mouse, and an unseen area around it gives the finger
 * 44 by 44 px. Its neighbours need the room below, or one area covers the next button.
 */
export const TAP = "relative max-sm:min-h-0 max-sm:after:absolute max-sm:after:inset-[min(0px,calc((100%-2.75rem)/2))] pointer-coarse:after:absolute pointer-coarse:after:inset-[min(0px,calc((100%-2.75rem)/2))]";
/** A row of such buttons with words: room above and below for their areas, also when the row wraps. */
export const TAP_ROW = "max-sm:gap-x-3 max-sm:gap-y-5 max-sm:py-2.5 pointer-coarse:gap-x-3 pointer-coarse:gap-y-5 pointer-coarse:py-2.5";
/** A lone one: the same room around it. */
export const TAP_SPACE = "max-sm:my-2.5 pointer-coarse:my-2.5";
/** Icon buttons side by side: each area reaches 10 px past its button. */
const ICONS = "flex items-center gap-1.5 max-sm:gap-5 pointer-coarse:gap-5";

/** The Ask button: its icon and word (`title`), named for the item it asks about. */
export function AskButton({ ref, label, title, expanded, onClick }: { ref?: Ref<HTMLButtonElement>; label: string; title: string; expanded?: boolean; onClick: () => void }) {
  return (
    <Button ref={ref} type="button" size="xs" variant="ghost" className={cn(TAP, "text-muted-foreground")} aria-label={label} title={title} aria-expanded={expanded} onClick={onClick}>
      <MessageCircleQuestion aria-hidden />{title}
    </Button>
  );
}

export interface CardMenuItem {
  label: string;
  /** The name a screen reader says, when the label alone does not tell which item it acts on. */
  name?: string;
  /** A small heading above this item: what it and the ones after it do. */
  heading?: string;
  disabled?: boolean;
  /** A link; `onClick` then runs before it is followed. */
  href?: string;
  onClick?: (e: MouseEvent) => void;
}

interface CardActionsProps {
  /** The one button with a border or fill; a question's own answers are all main. */
  main?: ReactNode;
  ask?: ReactNode;
  more?: readonly CardMenuItem[];
  /** The name of the "⋯" button. */
  moreLabel: string;
  /** The "⋯" button, to give it the focus back. */
  moreRef?: Ref<HTMLButtonElement>;
}

export function CardActions({ main, ask, more = [], moreLabel, moreRef }: CardActionsProps) {
  if (!main && !ask && !more.length) return null;
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-1.5", TAP_ROW)}>
      {main}
      {(ask || more.length > 0) && (
        <span className={ICONS}>
          {ask}
          {more.length > 0 && (
            <Popover label={moreLabel} align="end" trigger={(p) => <Button {...p} ref={moreRef} type="button" size="icon-xs" variant="ghost" className={cn(TAP, "text-muted-foreground")} aria-label={moreLabel}><MoreHorizontal aria-hidden /></Button>}>
              <div role="menu" aria-label={moreLabel} className="flex w-56 flex-col py-1">
                {more.map((item) => <MenuEntry key={item.label} item={item} />)}
              </div>
            </Popover>
          )}
        </span>
      )}
    </div>
  );
}

function MenuEntry({ item: { label, name, heading, disabled, href, onClick } }: { item: CardMenuItem }) {
  const click = (e: MouseEvent) => closeMenu(e, () => onClick?.(e));
  return (
    <>
      {heading && <p role="presentation" className="border-t px-3 pt-2 text-xs text-muted-foreground first:border-t-0">{heading}</p>}
      {href
        ? <a role="menuitem" href={href} aria-label={name} className={MENU_ITEM} onClick={click}>{label}</a>
        : <button type="button" role="menuitem" aria-label={name} disabled={disabled} className={MENU_ITEM} onClick={click}>{label}</button>}
    </>
  );
}
