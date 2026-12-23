import { cn } from "@/lib/cn.ts";
import { useNeeds } from "@/lib/needs.store.ts";

/** The one number of what waits on the owner (`useNeeds().count`), on a nav item, a bell or the menu button; renders nothing at zero. `className` positions it. */
export function NeedsBadge({ className }: { className?: string }) {
  const n = useNeeds().count;
  if (!n) return null;
  return (
    <span aria-label={`${n} waiting for you`} className={cn("inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-tone-danger px-1 text-[10px] leading-none font-semibold text-white tabular-nums dark:text-background", className)}>
      {n > 99 ? "99+" : n}
    </span>
  );
}
