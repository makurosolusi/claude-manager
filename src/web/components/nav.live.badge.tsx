import { ActMark } from "@/components/act.mark.tsx";
import { cn } from "@/lib/cn.ts";
import type { NavLive } from "@/lib/nav.live.ts";

/** "2 working": what a sidebar item says and what its tooltip adds in the rail. */
export const navLiveText = (l: NavLive): string => `${l.count} ${l.word}`;

/** Activity picture (working, else waiting for you) and count after a nav label; the rail keeps the picture only. The words are read out after the label ("Workspace, 2 working"). */
export function NavLiveBadge({ live, rail, className }: { live: NavLive; rail?: boolean; className?: string }) {
  return (
    <>
      <span className="sr-only">, {navLiveText(live)}</span>
      <span aria-hidden data-nav-live={live.count} className={cn("inline-flex items-center gap-1 text-[11px] leading-none font-medium text-tone-info-fg tabular-nums", className)}>
        <ActMark act={live.pulse ? "think" : "you"} size={12} />
        {!rail && live.count}
      </span>
    </>
  );
}
