import { TriangleAlert } from "lucide-react";
import type { SyncMeta } from "../../server/dashboard.types.ts";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";
import { SHELL_ICON } from "@/lib/icon.map.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { hostState, syncExplain, syncState, type HostState } from "@/lib/system.status.ts";
import { useInbox } from "@/lib/use.managers.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    host: { checking: "Checking background service", up: "Background service running", down: "Background service down", stopped: "Background service stopped", error: "Background service error" },
    short: { checking: "Checking", up: "Running", down: "Down", stopped: "Stopped", error: "Error" },
    sync: { failed: "Sync failed", stalled: "Sync stalled" }, syncShort: { failed: "Failed", stalled: "Stalled" }, open: "Open managers",
  },
  {
    host: { checking: "Layanan latar diperiksa", up: "Layanan latar berjalan", down: "Layanan latar mati", stopped: "Layanan latar berhenti", error: "Layanan latar bermasalah" },
    short: { checking: "Memeriksa", up: "Berjalan", down: "Mati", stopped: "Berhenti", error: "Error" },
    sync: { failed: "Sinkronisasi gagal", stalled: "Sinkronisasi macet" }, syncShort: { failed: "Gagal", stalled: "Macet" }, open: "Buka manager",
  },
);
/** `short`: the label below sm, where the full text will not fit but must stay visible. */
export const hostLabel = (state: HostState, short = false): string => SAY()[short ? "short" : "host"][state];
export const syncLabel = (state: "failed" | "stalled", short = false): string => SAY()[short ? "syncShort" : "sync"][state];
const CHIP = "inline-flex h-6 items-center gap-1 rounded-sm border px-1.5 text-xs font-medium whitespace-nowrap";

/** Top-bar chips for trouble only: host down/stopped (links to Managers) and sync stalled/failed (tooltip holds the error). Below sm the text is a short label (never icon-only). */
export function StatusChips({ meta }: { meta: SyncMeta | undefined }) {
  const { error, loaded } = useInbox();
  const host = hostState(error, loaded);
  const now = useNow(SECOND_TICK_MS);
  const sync = syncState(meta, now);
  return (
    <>
      {(host === "down" || host === "stopped") && (
        <a href="#/managers" className={cn(CHIP, "max-sm:h-11 shrink-0 relative max-sm:after:absolute max-sm:after:-inset-y-3 max-sm:after:inset-x-0 max-sm:after:content-[''] border-tone-warning-border bg-tone-warning-bg text-tone-warning-fg outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring")}>
          {/* At 320 px the word alone has to fit between the other buttons. */}
          <SHELL_ICON.hostDown aria-hidden className="size-3.5 shrink-0 max-[22.5rem]:hidden" />
          <span className="sm:hidden">{hostLabel(host, true)}</span>
          <span className="max-sm:hidden">{hostLabel(host)}</span>
          <span className="max-lg:sr-only">· {SAY().open}</span>
        </a>
      )}
      {(sync === "stalled" || sync === "failed") && (
        <Tooltip focusable side="bottom" content={syncExplain(meta, now)}>
          <span className={cn(CHIP, sync === "failed" ? "border-tone-danger-border bg-tone-danger-bg text-tone-danger-fg" : "border-tone-warning-border bg-tone-warning-bg text-tone-warning-fg")}>
            <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
            <span className="sm:hidden">{syncLabel(sync, true)}</span>
            <span className="max-sm:hidden">{syncLabel(sync)}</span>
          </span>
        </Tooltip>
      )}
    </>
  );
}
