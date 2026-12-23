import { cn } from "@/lib/cn.ts";
import { useDueCount } from "@/lib/reminders.client.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ due: (n: number) => `${n} due` }, { due: (n) => `${fmtInt(n)} jatuh tempo` });

/** Count of open reminders whose time has come, on the Reminders nav item; nothing at zero. */
export function DueBadge({ tick, className }: { tick: number; className?: string }) {
  const n = useDueCount(tick);
  if (!n) return null;
  return (
    <span aria-label={SAY().due(n)} className={cn("inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-tone-warning px-1 text-[10px] leading-none font-semibold text-white tabular-nums dark:text-background", className)}>
      {n > 99 ? "99+" : n}
    </span>
  );
}
