import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { LiveDot, type LiveTone } from "@/components/live.dot.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { closeMenu, MENU_ITEM } from "@/components/workspace.header.tsx";

// The parts the message box's two menus (Options, voice) share, like the header's More menu.

interface EntryProps {
  icon: LucideIcon;
  name: string;
  /** The state in words, shown beside the name and read out with it. */
  state?: string;
  mark?: LiveTone;
  disabled?: boolean;
  popup?: "dialog";
  onSelect: () => void;
}

/** One entry: icon, name, its state in words, a dot when that state matters. */
export function ComposerEntry({ icon: Icon, name, state, mark, disabled, popup, onSelect }: EntryProps) {
  return (
    <button type="button" role="menuitem" aria-label={state ? `${name}: ${state}` : name} aria-haspopup={popup} disabled={disabled} className={`${MENU_ITEM} disabled:opacity-50`} onClick={(e) => closeMenu(e, onSelect)}>
      <Icon aria-hidden className="size-4 flex-none text-muted-foreground" />
      <span className="flex-none">{name}</span>
      <span className="min-w-0 flex-1 truncate text-right text-xs text-muted-foreground">{state}</span>
      {mark && <LiveDot tone={mark} label="" pulse={false} />}
    </button>
  );
}

/** Opens a `ParkedPopover` from a menu entry. The focus goes to its anchor first: a panel without entries leaves it there. */
export const openParked = (id: string): void => {
  const el = document.getElementById(id);
  el?.focus();
  el?.click();
};

/** A popover that opens where button `anchor` is, from an entry of that button's menu. Its own trigger is invisible and hands the focus to `anchor`. */
export function ParkedPopover({ id, anchor, label, children }: { id: string; anchor: string; label: string; children: ReactNode }) {
  return (
    <Popover label={label} trigger={(p) => (
      <button type="button" id={id} tabIndex={-1} aria-hidden="true" onFocus={() => document.getElementById(anchor)?.focus()} {...p} className="pointer-events-none absolute inset-0 opacity-0" />
    )}>{children}</Popover>
  );
}
