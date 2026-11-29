import type { SyncMeta } from "../../server/dashboard.types.ts";
import { HostFooter, SyncFooter } from "@/components/shell.status.tsx";
import { ThemeToggle } from "@/components/theme.toggle.tsx";
import { cn } from "@/lib/cn.ts";
import { SHELL_ICON } from "@/lib/icon.map.ts";

/** Sidebar and drawer footer: host status, sync status, Devices (only when `onDevices` is given, i.e. writes are allowed) and theme. */
export function SidebarFooter({ rail, meta, onDevices }: { rail?: boolean; meta: SyncMeta | undefined; onDevices?: () => void }) {
  return (
    <div className={cn("flex flex-col gap-0.5 border-t p-2", rail && "items-center")}>
      <HostFooter rail={rail} />
      <SyncFooter meta={meta} rail={rail} />
      {onDevices && (
        <button
          type="button"
          title="Devices"
          onClick={onDevices}
          className={cn("flex h-9 w-full items-center gap-2 rounded-md px-2 text-xs text-muted-foreground outline-hidden hover:bg-surface-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-lg:min-h-11", rail && "justify-center")}
        >
          <SHELL_ICON.devices aria-hidden className="size-4 shrink-0" />
          <span className={rail ? "sr-only" : undefined}>Devices</span>
        </button>
      )}
      <div className={cn("px-2 pt-1", rail && "px-0")}>
        <ThemeToggle compact={rail} />
      </div>
    </div>
  );
}
