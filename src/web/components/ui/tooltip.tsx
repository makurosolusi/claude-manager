import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/cn.ts";
import { placeTooltip, placeWhenStill, tooltipAt } from "@/lib/tooltip.place.ts";
import { Z } from "@/lib/layers.ts";

interface TooltipProps {
  content: ReactNode;
  children: ReactNode;
  side?: "top" | "bottom" | "right";
  /** Make the wrapper itself the keyboard trigger (for non-interactive children like a number). */
  focusable?: boolean;
  className?: string;
  /** Keep the bubble down (e.g. while the trigger's own menu is open and the bubble would cover it). */
  suppressed?: boolean;
}

/** True where the browser has native popovers (the top layer); elsewhere the bubble falls back to an absolute box beside the trigger. */
const hasTopLayer = (el: HTMLElement) => typeof el.showPopover === "function";

/**
 * Tooltip (no Radix): visible on hover or focus within the trigger. The bubble is a `popover="manual"` in the top layer, so no page,
 * panel or menu can cover or clip it; it is placed from the trigger rect and kept inside the viewport.
 */
export function Tooltip({ content, children, side = "top", focusable, className, suppressed }: TooltipProps) {
  const id = useId();
  const wrap = useRef<HTMLSpanElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const [place, setPlace] = useState({ dx: 0, flip: false });
  const wanted = useRef(false);
  const placeTop = () => {
    const el = bubble.current;
    if (!wanted.current || !el || !wrap.current) return;
    if (!el.matches(":popover-open")) el.showPopover();
    const at = tooltipAt(wrap.current.getBoundingClientRect(), { width: el.offsetWidth, height: el.offsetHeight }, { width: innerWidth, height: innerHeight }, side);
    el.style.left = `${at.left}px`;
    el.style.top = `${at.top}px`;
  };
  const showTop = () => {
    if (wanted.current && wrap.current) placeWhenStill(wrap.current, document.getAnimations(), placeTop, hide);
  };
  const show = () => {
    const el = bubble.current;
    if (!el || suppressed) return;
    wanted.current = true;
    // Next frame: focus can arrive while the browser is still showing a menu popover, and a nested show throws.
    if (hasTopLayer(el)) requestAnimationFrame(showTop);
    // Fallback: the bubble is hidden, not removed, so it can be measured before it shows; hide resets it.
    else setPlace(placeTooltip(el.getBoundingClientRect(), { width: innerWidth, height: innerHeight }, side));
  };
  const hide = () => {
    const el = bubble.current;
    wanted.current = false;
    if (el && hasTopLayer(el) && el.matches(":popover-open")) el.hidePopover();
    setPlace({ dx: 0, flip: false });
  };
  useEffect(() => { if (suppressed) hide(); });
  const at = place.flip ? (side === "top" ? "bottom" : "top") : side;
  return (
    <span
      ref={wrap}
      className={cn("group/tip relative inline-flex rounded-sm", focusable && "cursor-help", className)}
      tabIndex={focusable ? 0 : undefined}
      aria-describedby={id}
      onPointerEnter={show} onFocus={show} onPointerLeave={hide} onBlur={hide}
    >
      {children}
      <span
        id={id}
        ref={bubble}
        role="tooltip"
        popover="manual"
        style={place.dx ? { transform: `translateX(${place.dx}px)` } : undefined}
        className={cn(
          `pointer-events-none invisible absolute ${Z.toast} w-max max-w-[min(16rem,calc(100vw-2rem))] rounded-md border bg-popover px-2.5 py-1.5 text-left text-xs font-normal whitespace-normal text-popover-foreground opacity-0 shadow-md`,
          "transition-opacity",
          !suppressed && "group-focus-within/tip:visible group-focus-within/tip:opacity-100 group-hover/tip:visible group-hover/tip:opacity-100",
          at === "right" ? "left-full top-1/2 ml-2 -translate-y-1/2" : cn("right-0", at === "top" ? "bottom-full mb-1.5" : "top-full mt-1.5"),
          // In the top layer: placed by `show` in viewport coordinates.
          "open:fixed open:inset-auto open:m-0 open:visible open:translate-none open:opacity-100",
        )}
      >
        {content}
      </span>
    </span>
  );
}
