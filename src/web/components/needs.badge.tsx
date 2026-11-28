import { useNeedsYouCount } from "@/lib/use.managers.ts";

/** Red count on the Managers nav item; renders nothing at zero. Mounting it opens the app-wide managers socket. */
export function NeedsBadge() {
  const n = useNeedsYouCount();
  if (!n) return null;
  return (
    <span aria-label={`${n} waiting for you`} className="absolute top-1 left-1/2 ml-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-tone-danger px-1 text-[10px] leading-none font-semibold text-white tabular-nums dark:text-background lg:static lg:ml-0.5 lg:left-auto">
      {n > 99 ? "99+" : n}
    </span>
  );
}
