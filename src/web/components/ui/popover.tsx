import type React from "react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/cn.ts";
import { takeEscape } from "@/lib/escape.ts";

const GAP_PX = 4;
const EDGE_PX = 8;
const ITEMS = "[role=menuitem]:not(:disabled),[role=menuitemradio]:not(:disabled),[role=menuitemcheckbox]:not(:disabled)";

/** Index the focus moves to for a menu key, or null for other keys (wraps at both ends). */
export function menuStep(key: string, at: number, count: number): number | null {
  if (key === "ArrowDown") return (at + 1) % count;
  if (key === "ArrowUp") return (at - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

/** What arrows move between: menu entries, else the choices of a list. */
const LIST_ITEMS = `${ITEMS},[role=option]:not([aria-disabled=true]),input[type=checkbox]:not(:disabled),input[type=radio]:not(:disabled)`;
const FOCUSABLE = "input:not(:disabled),textarea:not(:disabled),select:not(:disabled),button:not(:disabled),a[href],[tabindex]:not([tabindex='-1'])";

const TEXT_FIELD = "textarea,input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit])";

/**
 * On open the focus moves into the panel (first menu entry, else first control, else the panel); what already holds it keeps it.
 * A menu that starts with choices opens on the chosen one; one that starts with actions keeps its first action, whatever is checked below.
 * On a touch screen a text field would bring up the keyboard, so the panel takes the focus instead.
 */
export function enterPanel(panel: HTMLElement, active: Element | null, touch = globalThis.matchMedia?.("(pointer: coarse)").matches ?? false): void {
  if (active && panel.contains(active)) return;
  const entry = `[role=menu] :is(${ITEMS})`;
  const choices = panel.querySelector("[role=menu] :is([role=menuitem],[role=menuitemradio])")?.matches("[role=menuitemradio]");
  const first = (choices ? panel.querySelector<HTMLElement>(`${entry}[aria-checked="true"]`) : null) ?? panel.querySelector<HTMLElement>(entry) ?? panel.querySelector<HTMLElement>(FOCUSABLE) ?? panel;
  (touch && first.matches?.(TEXT_FIELD) ? panel : first).focus();
}

/**
 * Arrows, Home and End between the entries of a panel; they then no longer scroll the page. From a search box only ArrowDown leaves it,
 * and every other field keeps its own keys. A radio button keeps them too: arrows choose, as in any native group.
 */
export function panelKey(e: Pick<React.KeyboardEvent, "key" | "preventDefault">, panel: HTMLElement, active: Element | null): void {
  if (active?.matches("input[type=radio]")) return;
  const all = [...panel.querySelectorAll<HTMLElement>(LIST_ITEMS)];
  const at = all.indexOf(active as HTMLElement);
  const field = at < 0 && active?.matches("input,textarea,select");
  if (!all.length || (field && !(e.key === "ArrowDown" && active!.matches("input[type=search]")))) return;
  const next = at < 0 && e.key === "ArrowUp" ? all.length - 1 : menuStep(e.key, at, all.length);
  if (next === null) return;
  e.preventDefault();
  all[next]!.focus();
}

/** While `open`, `place` runs again when the page or a box around the button scrolls or the window changes size. */
export function useFollow(open: boolean, panel: React.RefObject<HTMLElement | null>, place: () => void): void {
  const latest = useRef(place);
  latest.current = place;
  useEffect(() => {
    if (!open) return;
    const move = (e: Event) => { if (!(e.target instanceof Node && panel.current?.contains(e.target))) latest.current(); };
    window.addEventListener("scroll", move, true);
    window.addEventListener("resize", move);
    return () => { window.removeEventListener("scroll", move, true); window.removeEventListener("resize", move); };
  }, [open, panel]);
}

export interface PopoverProps {
  trigger: (props: { popoverTarget: string; "aria-expanded": boolean }) => ReactNode;
  children: ReactNode;
  align?: "start" | "end";
  label: string;
}

/** Native-popover panel (top layer, Esc and light-dismiss built in), placed from the trigger rect and flipped above when there is no room below. */
export function Popover({ trigger, children, align = "start", label }: PopoverProps) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  /** The panel's size after the last placing, so only a real change places it again. */
  const placed = useRef("");
  const sizeOf = (el: HTMLElement) => `${el.offsetWidth}x${el.offsetHeight}`;

  const place = () => {
    const el = ref.current;
    const btn = document.querySelector<HTMLElement>(`[popovertarget="${CSS.escape(id)}"]`);
    if (!el || !btn) return;
    const r = btn.getBoundingClientRect();
    const w = el.offsetWidth;
    // The height the content asks for: an earlier maxHeight may hold the box smaller than that.
    const h = el.offsetHeight + Math.max(0, el.scrollHeight - el.clientHeight);
    const below = innerHeight - r.bottom - GAP_PX - EDGE_PX;
    const flip = h > below && r.top > below;
    const left = align === "end" ? r.right - w : r.left;
    el.style.left = `${Math.max(EDGE_PX, Math.min(left, innerWidth - w - EDGE_PX))}px`;
    el.style.top = `${flip ? Math.max(EDGE_PX, r.top - h - GAP_PX) : r.bottom + GAP_PX}px`;
    el.style.maxHeight = `${Math.max(160, flip ? r.top - GAP_PX - EDGE_PX : below)}px`;
    placed.current = sizeOf(el);
  };

  const close = () => {
    ref.current?.hidePopover?.();
    document.querySelector<HTMLElement>(`[popovertarget="${CSS.escape(id)}"]`)?.focus();
  };

  useFollow(open, ref, place);

  // Content that grows while open (a button turning into a progress block) places the panel again.
  useEffect(() => {
    const el = ref.current;
    if (!open || !el || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => { if (sizeOf(el) !== placed.current) place(); });
    watch.observe(el);
    return () => watch.disconnect();
  }, [open]);

  // Esc while the focus is not inside (it went back to the trigger or elsewhere): closes this and nothing under it.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const el = ref.current;
      if (!el || el.contains(e.target as Node) || el.querySelector("[popover=auto]:popover-open")) return; // its own keys below, or a menu opened from it
      if (!takeEscape(e, false)) return;
      e.stopPropagation();
      close();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [open]);

  /** Arrows/Home/End move between entries (panelKey); Esc closes and returns focus to the trigger. */
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      if (e.nativeEvent.isComposing) return;
      e.preventDefault(); // used: a dialog or drawer around this menu stays open
      close();
      return;
    }
    if (!e.defaultPrevented) panelKey(e, e.currentTarget, document.activeElement);
  };

  return (
    <>
      {trigger({ popoverTarget: id, "aria-expanded": open })}
      <div
        ref={ref}
        id={id}
        popover="auto"
        role="dialog"
        aria-label={label}
        tabIndex={-1}
        onToggle={(e) => {
          setOpen(e.newState === "open");
          if (e.newState !== "open") return;
          place();
          enterPanel(e.currentTarget, document.activeElement);
        }}
        onKeyDown={onKeyDown}
        className={cn(
          "fixed inset-auto m-0 min-w-56 max-w-[calc(100vw-1rem)] overflow-auto rounded-md border bg-popover p-0 text-popover-foreground shadow-md outline-hidden",
        )}
      >
        {children}
      </div>
    </>
  );
}
