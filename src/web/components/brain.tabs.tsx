import type { ReactNode } from "react";
import { cn } from "@/lib/cn.ts";

export type BrainTab = "global" | "project";
const TABS: { id: BrainTab; label: string }[] = [{ id: "global", label: "Global" }, { id: "project", label: "This project" }];

/** "Global | This project" tabs (44 px targets) over the open panel. */
export function BrainTabs({ tab, onTab, children }: { tab: BrainTab; onTab: (t: BrainTab) => void; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-4">
      <div role="tablist" aria-label="Brain notes" className="flex gap-1 border-b">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" id={`brain-tab-${t.id}`} aria-selected={tab === t.id} aria-controls="brain-tabpanel" onClick={() => onTab(t.id)}
            className={cn("min-h-11 rounded-t-md px-4 text-sm outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring",
              tab === t.id ? "border-b-2 border-foreground font-semibold" : "text-muted-foreground hover:text-foreground")}>
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="brain-tabpanel" aria-labelledby={`brain-tab-${tab}`}>{children}</div>
    </div>
  );
}
