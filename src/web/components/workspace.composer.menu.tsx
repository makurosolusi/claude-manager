import type { ReactNode } from "react";
import { Check, OctagonX, TriangleAlert, type LucideIcon } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { LiveDot, type LiveTone } from "@/components/live.dot.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { closeMenu, MENU_ITEM } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";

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

const picture = (Icon: LucideIcon, tone: LiveTone) => <Icon aria-hidden className={cn("size-3.5 shrink-0", TONE_CLASSES[tone].text)} />;

/** A menu row's state at its end, as a picture; the row's name says it in words. Info and neutral tell no one state: a dot. */
export function ToneSign({ tone }: { tone: LiveTone }) {
  if (tone === "warning") return picture(TriangleAlert, tone);
  if (tone === "danger") return picture(OctagonX, tone);
  if (tone === "success") return <ActMark act="done" still />;
  return <LiveDot tone={tone} label="" pulse={false} />;
}

/** One entry: icon, name, its state in words, its picture when that state matters. */
export function ComposerEntry({ icon: Icon, name, state, mark, disabled, popup, onSelect }: EntryProps) {
  return (
    <button type="button" role="menuitem" aria-label={state ? `${name}: ${state}` : name} aria-haspopup={popup} disabled={disabled} className={`${MENU_ITEM} disabled:opacity-50`} onClick={(e) => closeMenu(e, onSelect)}>
      <Icon aria-hidden className="size-4 flex-none text-muted-foreground" />
      <span className="flex-none">{name}</span>
      <span className="min-w-0 flex-1 truncate text-right text-xs text-muted-foreground">{state}</span>
      {/* Info here is a setting that is on. */}
      {mark === "info" ? picture(Check, mark) : mark && <ToneSign tone={mark} />}
    </button>
  );
}

/** Opens a `ParkedPopover` from a menu entry. The focus goes to its anchor first: a panel without entries leaves it there. */
export const openParked = (id: string): void => {
  const el = document.getElementById(id);
  el?.focus();
  el?.click();
};

/** Opens one of the box's pickers without its button being pressed. Only inside `box`: another chat kept on the page has its own. */
export function openOption(box: ParentNode | null, picker: "model" | "effort" | "mode"): boolean {
  const el = box?.querySelector<HTMLElement>(`[data-chat-option="${picker}"]`);
  el?.focus();
  el?.click();
  return !!el;
}

/** A popover that opens where button `anchor` is, from an entry of that button's menu. Its own trigger is invisible and hands the focus to `anchor`. */
export function ParkedPopover({ id, anchor, label, option, children }: { id: string; anchor: string; label: string; /** Its name for `openOption`. */ option?: string; children: ReactNode }) {
  return (
    <Popover label={label} trigger={(p) => (
      <button type="button" id={id} data-chat-option={option} tabIndex={-1} aria-hidden="true" onFocus={() => document.getElementById(anchor)?.focus()} {...p} className="pointer-events-none absolute inset-0 opacity-0" />
    )}>{children}</Popover>
  );
}
