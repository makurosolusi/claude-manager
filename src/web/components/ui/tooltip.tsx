import { useId, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/cn.ts";
import { placeTooltip } from "@/lib/tooltip.place.ts";

interface TooltipProps {
  content: ReactNode;
  children: ReactNode;
  side?: "top" | "bottom" | "right";
  /** Make the wrapper itself the keyboard trigger (for non-interactive children like a number). */
  focusable?: boolean;
  className?: string;
}

/** Tooltip (no Radix): visible on hover or focus within the trigger. On show it measures the bubble and shifts or flips it so it stays inside the viewport. */
export function Tooltip({ content, children, side = "top", focusable, className }: TooltipProps) {
  const id = useId();
  const bubble = useRef<HTMLSpanElement>(null);
  const [place, setPlace] = useState({ dx: 0, flip: false });
  // The bubble is hidden, not removed, so it can be measured before it shows; hide resets it, so every show measures the natural box.
  const show = () => {
    const el = bubble.current;
    if (el) setPlace(placeTooltip(el.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }, side));
  };
  const hide = () => setPlace({ dx: 0, flip: false });
  const at = place.flip ? (side === "top" ? "bottom" : "top") : side;
  return (
    <span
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
        style={place.dx ? { transform: `translateX(${place.dx}px)` } : undefined}
        className={cn(
          "pointer-events-none invisible absolute z-50 w-max max-w-[min(16rem,calc(100vw-2rem))] rounded-md border bg-popover px-2.5 py-1.5 text-left text-xs font-normal whitespace-normal text-popover-foreground opacity-0 shadow-md",
          "transition-opacity group-focus-within/tip:visible group-focus-within/tip:opacity-100 group-hover/tip:visible group-hover/tip:opacity-100",
          at === "right" ? "left-full top-1/2 ml-2 -translate-y-1/2" : cn("right-0", at === "top" ? "bottom-full mb-1.5" : "top-full mt-1.5"),
        )}
      >
        {content}
      </span>
    </span>
  );
}
