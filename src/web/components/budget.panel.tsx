import { useId, useState, type ReactNode } from "react";
import { Check, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import type { SmartPatch } from "@/lib/smart.client.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ saved: "Saved" }, { saved: "Tersimpan" });

/** A titled settings card on the budget page; `saved` says beside the title that the last change here was kept. */
export function Panel({ icon: Icon, title, hint, saved, children }: { icon?: LucideIcon; title: string; hint?: ReactNode; saved?: boolean; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-3 rounded-lg bg-card p-4">
      <div className="flex flex-col gap-0.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id={id} className={cn("text-sm font-semibold", Icon && "flex min-w-0 items-center gap-1.5")}>
            {Icon ? <><Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" /><span className="min-w-0">{title}</span></> : title}
          </h2>
          <span role="status" className="inline-flex items-center gap-1 text-xs text-muted-foreground">{saved && <><Check aria-hidden className="size-3.5" />{SAY().saved}</>}</span>
        </div>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

/** A card's own save, so the result shows in the card that asked for it. */
export function useSaved(onSave: (patch: SmartPatch) => Promise<boolean>): { saved: boolean; save: (patch: SmartPatch) => Promise<boolean> } {
  const [saved, setSaved] = useState(false);
  const save = async (patch: SmartPatch) => {
    setSaved(false);
    const ok = await onSave(patch);
    setSaved(ok);
    return ok;
  };
  return { saved, save };
}

/** Row class for a labelled checkbox or select, 44px tall on phones. */
export const FIELD_ROW = "flex min-h-11 items-center gap-2 text-sm sm:min-h-9";
/** Native select, styled like the shared input. */
export const SELECT =
  "h-11 min-w-0 rounded-md border border-input bg-background px-3 text-sm outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-60 sm:h-9";
