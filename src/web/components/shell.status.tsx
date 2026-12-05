import { TriangleAlert } from "lucide-react";
import type { SyncMeta } from "../../server/dashboard.types.ts";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";
import { SHELL_ICON } from "@/lib/icon.map.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { hostState, syncExplain, syncState, type HostState } from "@/lib/system.status.ts";
import { useInbox } from "@/lib/use.managers.ts";

const HOST_TEXT: Record<HostState, string> = { checking: "Checking host", up: "Host running", down: "Host down", stopped: "Host stopped", error: "Host error" };
/** Short labels for the top-bar chips below sm, where the full text will not fit but must stay visible. */
const HOST_SHORT: Partial<Record<HostState, string>> = { down: "Down", stopped: "Stopped" };
const CHIP = "inline-flex h-6 items-center gap-1 rounded-sm border px-1.5 text-xs font-medium whitespace-nowrap";

/** Top-bar chips for trouble only: host down/stopped (links to Managers) and sync stalled/failed (tooltip holds the error). Below sm the text is a short label (never icon-only). */
export function StatusChips({ meta }: { meta: SyncMeta | undefined }) {
  const { error, loaded } = useInbox();
  const host = hostState(error, loaded);
  const now = useNow(SECOND_TICK_MS);
  const sync = syncState(meta, now);
  const syncBad = sync === "stalled" || sync === "failed";
  return (
    <>
      {(host === "down" || host === "stopped") && (
        <a href="#/managers" className={cn(CHIP, "max-sm:h-11 relative max-sm:after:absolute max-sm:after:-inset-y-3 max-sm:after:inset-x-0 max-sm:after:content-[''] border-tone-warning-border bg-tone-warning-bg text-tone-warning-fg outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring")}>
          <SHELL_ICON.hostDown aria-hidden className="size-3.5 shrink-0" />
          <span className="sm:hidden">{HOST_SHORT[host]}</span>
          <span className="max-sm:hidden">{HOST_TEXT[host]}</span>
          <span className="max-lg:sr-only">· Open managers</span>
        </a>
      )}
      {syncBad && (
        <Tooltip focusable side="bottom" content={syncExplain(meta, now)}>
          <span className={cn(CHIP, sync === "failed" ? "border-tone-danger-border bg-tone-danger-bg text-tone-danger-fg" : "border-tone-warning-border bg-tone-warning-bg text-tone-warning-fg")}>
            <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
            <span className="sm:hidden">{sync === "failed" ? "Failed" : "Stalled"}</span>
            <span className="max-sm:hidden">{sync === "failed" ? "Sync failed" : "Sync stalled"}</span>
          </span>
        </Tooltip>
      )}
    </>
  );
}
