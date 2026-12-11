import { useId, type ReactNode } from "react";
import { cn } from "@/lib/cn.ts";

interface TooltipProps {
  content: ReactNode;
  children: ReactNode;
  side?: "top" | "bottom" | "right";
  /** Make the wrapper itself the keyboard trigger (for non-interactive children like a number). */
  focusable?: boolean;
  className?: string;
}

/** CSS-only tooltip (no Radix): visible on hover or focus within the trigger. */
export function Tooltip({ content, children, side = "top", focusable, className }: TooltipProps) {
  const id = useId();
  return (
    <span
      className={cn("group/tip relative inline-flex rounded-sm", focusable && "cursor-help", className)}
      tabIndex={focusable ? 0 : undefined}
      aria-describedby={id}
    >
      {children}
      <span
        id={id}
        role="tooltip"
        className={cn(
          "pointer-events-none invisible absolute z-50 w-max max-w-[min(16rem,calc(100vw-2rem))] rounded-md border bg-popover px-2.5 py-1.5 text-left text-xs font-normal whitespace-normal text-popover-foreground opacity-0 shadow-md",
          // On a phone the bubble spans the viewport (1rem margins) from where the icon sits vertically, so no anchor can push it off-screen.
          "max-sm:fixed max-sm:inset-x-4 max-sm:top-auto max-sm:bottom-auto max-sm:mx-0 max-sm:w-auto max-sm:max-w-none",
          "transition-opacity group-focus-within/tip:visible group-focus-within/tip:opacity-100 group-hover/tip:visible group-hover/tip:opacity-100",
          side === "right" ? "left-full top-1/2 ml-2 -translate-y-1/2" : cn("right-0", side === "top" ? "bottom-full mb-1.5" : "top-full mt-1.5"),
        )}
      >
        {content}
      </span>
    </span>
  );
}
