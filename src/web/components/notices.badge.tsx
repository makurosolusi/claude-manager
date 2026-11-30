import { cn } from "@/lib/cn.ts";
import { useUnreadNotices } from "@/lib/notices.unread.ts";

/** Muted count of unread notices on the Protection nav item; nothing at zero. Information, not a request for action. */
export function NoticesBadge({ tick, className }: { tick: number; className?: string }) {
  const n = useUnreadNotices(tick);
  if (!n) return null;
  return (
    <span aria-label={`${n} new`} className={cn("inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-muted px-1 text-[10px] leading-none font-medium text-muted-foreground tabular-nums", className)}>
      {n > 99 ? "99+" : n}
    </span>
  );
}
