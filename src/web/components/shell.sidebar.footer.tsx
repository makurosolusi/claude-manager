import type { ReactNode } from "react";
import type { SyncMeta } from "../../server/dashboard.types.ts";
import { HostFooter, SyncFooter } from "@/components/shell.status.tsx";
import { ThemeToggle } from "@/components/theme.toggle.tsx";
import { cn } from "@/lib/cn.ts";

/** Sidebar and drawer footer: the pinned links (`children`, i.e. Settings), host status, sync status and theme. */
export function SidebarFooter({ rail, meta, children }: { rail?: boolean; meta: SyncMeta | undefined; children?: ReactNode }) {
  return (
    <div className={cn("flex flex-col gap-0.5 border-t p-2", rail && "items-center")}>
      {children}
      <HostFooter rail={rail} />
      <SyncFooter meta={meta} rail={rail} />
      <div className={cn("px-2 pt-1", rail && "px-0")}>
        <ThemeToggle compact={rail} />
      </div>
    </div>
  );
}
