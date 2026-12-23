import { Activity as Pulse } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import type { Activity } from "@/lib/tasks.activity.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ last: "Last activity" }, { last: "Aktivitas terakhir" });

/** "Last activity" of each live manager (from its Work board): who is moving and what they did last. Nothing when no board answered. */
export function LastActivity({ rows }: { rows: readonly Activity[] }) {
  if (rows.length === 0) return null;
  return (
    <section aria-label={SAY().last} className="flex flex-col gap-1">
      <h2 className="flex items-center gap-2 text-sm font-semibold"><Pulse aria-hidden className="size-3.5 text-muted-foreground" />{SAY().last}</h2>
      <ul className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
        {rows.map((r) => (
          <li key={r.id} className="flex min-w-0 gap-2">
            <span className="max-w-[40%] flex-none truncate font-medium">{r.label}</span>
            <span className={cn("min-w-0 truncate", r.stalled ? "text-tone-danger-fg" : "text-muted-foreground")} title={r.line}>{r.line}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
