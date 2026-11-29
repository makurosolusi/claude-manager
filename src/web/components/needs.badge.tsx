import { cn } from "@/lib/cn.ts";
import { useNeedsYouCount } from "@/lib/use.managers.ts";

/** Red count on the Managers nav item and the menu button; renders nothing at zero. Mounting it opens the app-wide managers socket. `className` positions it. */
export function NeedsBadge({ className }: { className?: string }) {
  const n = useNeedsYouCount();
  if (!n) return null;
  return (
    <span aria-label={`${n} waiting for you`} className={cn("inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-tone-danger px-1 text-[10px] leading-none font-semibold text-white tabular-nums dark:text-background", className)}>
      {n > 99 ? "99+" : n}
    </span>
  );
}
