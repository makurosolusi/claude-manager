import type { ReactNode } from "react";
import type { SyncMeta } from "../../server/dashboard.types.ts";
import { SystemCard } from "@/components/shell.system.tsx";
import { UpdateCard } from "@/components/update.card.tsx";
import { ThemeToggle } from "@/components/theme.toggle.tsx";
import { WhatsnewEntry } from "@/components/whatsnew.entry.tsx";
import { cn } from "@/lib/cn.ts";

/**
 * Sidebar and drawer footer: the What's new row (unread dot after an update), the System card (engine + sync, opens details), then the pinned Settings link (`children`)
 * beside the theme button. `rail` stacks icons only; `tall` gives the drawer 44px touch rows. `slim`: the status bar shows
 * What's new, the update and the system status, so only Settings and the theme button stay.
 */
export function SidebarFooter({ rail, tall, slim, meta, children }: { rail?: boolean; tall?: boolean; slim?: boolean; meta: SyncMeta | undefined; children?: ReactNode }) {
  return (
    <div className={cn("flex flex-col gap-0.5 border-t p-2", rail && "items-center")}>
      {!slim && <>
        <WhatsnewEntry rail={rail} tall={tall} />
        {!rail && <UpdateCard />}
        <SystemCard meta={meta} rail={rail} tall={tall} />
      </>}
      <div className={cn("flex gap-0.5", rail ? "flex-col items-center" : "items-center")}>
        <div className={cn("min-w-0", rail ? "w-full" : "flex-1")}>{children}</div>
        <ThemeToggle compact tooltipSide={rail ? "right" : "top"} />
      </div>
    </div>
  );
}
