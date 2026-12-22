import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { menuStep } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";
import { tooltipAt, type BoxRect } from "@/lib/tooltip.place.ts";

export interface MenuAction { label: string; icon: LucideIcon; onClick: () => void; danger?: boolean; disabled?: boolean; /** Second line. */ hint?: string | null }

const MENU_ITEM = "flex min-h-9 w-full items-center gap-3 px-3 py-1.5 text-left text-sm outline-hidden hover:bg-accent focus-visible:bg-accent disabled:opacity-50 max-sm:min-h-touch pointer-coarse:min-h-touch";

/** The rows of a `role=menu`. */
export function MenuRows({ items, label, onPicked }: { items: readonly MenuAction[]; label: string; onPicked?: () => void }) {
  return (
    <div role="menu" aria-label={label} className="flex flex-col py-1">
      {items.map(({ label: text, icon: Icon, onClick, danger, disabled, hint }) => (
        <button key={text} type="button" role="menuitem" disabled={disabled} onClick={(e) => { e.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover?.(); onPicked?.(); onClick(); }} className={cn(MENU_ITEM, danger && "text-tone-danger-fg")}>
          <Icon aria-hidden className="size-4 shrink-0" />
          <span className="flex min-w-0 flex-col">{text}{hint && <span className="max-w-60 text-xs whitespace-normal text-muted-foreground">{hint}</span>}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * A menu beside `anchor`, in the browser's top layer. One stands for all messages, so a long chat carries no hidden menus.
 * Not a light-dismiss popover: that would close again when the finger of a long press lifts.
 */
export function AnchoredMenu({ anchor, label, items, onClose }: { anchor: BoxRect; label: string; items: readonly MenuAction[]; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.showPopover?.();
    const at = tooltipAt(anchor, { width: el.offsetWidth, height: el.offsetHeight }, { width: innerWidth, height: innerHeight }, "bottom", 8);
    el.style.left = `${at.left}px`;
    el.style.top = `${Math.max(8, Math.min(at.top, innerHeight - el.offsetHeight - 8))}px`;
    el.querySelector<HTMLElement>("[role=menuitem]:not(:disabled)")?.focus({ preventScroll: true });
  }, [anchor]);
  useEffect(() => {
    const away = (e: Event) => { if (!(e.target instanceof Node && box.current?.contains(e.target))) close.current(); };
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("wheel", away, { capture: true, passive: true });
    addEventListener("resize", away);
    return () => { document.removeEventListener("pointerdown", away, true); document.removeEventListener("wheel", away, true); removeEventListener("resize", away); };
  }, []);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation(); // the list around it moves on the same arrow keys
    if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); onClose(); return; }
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>("[role=menuitem]:not(:disabled)")];
    const next = menuStep(e.key, all.indexOf(document.activeElement as HTMLElement), all.length);
    if (next === null || !all.length) return;
    e.preventDefault();
    all[next]!.focus();
  };
  return (
    <div ref={box} popover="manual" onKeyDown={onKeyDown} className="fixed inset-auto m-0 min-w-44 overflow-hidden rounded-lg border bg-popover p-0 text-popover-foreground shadow-overlay">
      <MenuRows label={label} items={items} onPicked={onClose} />
    </div>
  );
}

const PRESS_MS = 450;
const PRESS_SLOP_PX = 10;

/** Long press of a finger or pen. The click that ends the press is swallowed, so nothing under the finger opens. */
export function useLongPress(onPress: (el: HTMLElement) => void) {
  const held = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const fired = useRef(false);
  const stop = () => { if (held.current) clearTimeout(held.current.timer); held.current = null; };
  useEffect(() => stop, []);
  return {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      fired.current = false;
      if (e.pointerType === "mouse" || (e.target instanceof Element && e.target.closest("dialog"))) return; // the picture viewer has its own gestures
      const el = e.currentTarget;
      stop();
      held.current = { x: e.clientX, y: e.clientY, timer: setTimeout(() => { fired.current = true; held.current = null; onPress(el); }, PRESS_MS) };
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => { const h = held.current; if (h && Math.hypot(e.clientX - h.x, e.clientY - h.y) > PRESS_SLOP_PX) stop(); },
    onPointerUp: stop,
    onPointerCancel: stop,
    onClickCapture: (e: { preventDefault(): void; stopPropagation(): void }) => { if (fired.current) { fired.current = false; e.preventDefault(); e.stopPropagation(); } },
    // Android's own menu for a long-pressed link would cover this one.
    onContextMenu: (e: { preventDefault(): void }) => { if (fired.current || held.current) e.preventDefault(); },
  };
}

/** A line over the box or instead of it: who is waiting for what. */
export function Notice({ tone = "neutral", children, role = "status" }: { tone?: "neutral" | "warning" | "danger"; children: ReactNode; role?: "status" | "alert" }) {
  const look = { neutral: "bg-muted text-muted-foreground", warning: "bg-tone-warning-bg text-tone-warning-fg", danger: "bg-tone-danger-bg text-tone-danger-fg" }[tone];
  return <p role={role} className={cn("shrink-0 px-4 py-2 text-center text-[13px] leading-5 [overflow-wrap:anywhere]", look)}>{children}</p>;
}
