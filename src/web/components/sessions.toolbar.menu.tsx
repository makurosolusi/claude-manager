import { useState } from "react";
import { ArrowDownUp, Download, Ellipsis, Link2 } from "lucide-react";
import { ChoiceMenu } from "@/components/choice.menu.tsx";
import { FilterChips } from "@/components/filter.chips.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";

const ITEM = "flex min-h-11 w-full items-center gap-2 rounded-sm px-2 text-left text-sm outline-hidden hover:bg-accent focus-visible:bg-accent sm:min-h-8";
const FOCUS = "focus-ring";
/** How long "Link copied" stays in the menu. */
const COPIED_MS = 2000;

/** Sort menu: one select of named orders ("Most expensive"); `value` is "key:dir". */
export function SortSelect({ value, options, onChange }: { value: string; options: readonly { value: string; label: string }[]; onChange: (v: string) => void }) {
  const known = options.some((o) => o.value === value);
  return <ChoiceMenu label="Sort" icon={ArrowDownUp} value={value} onChange={onChange} options={known ? options : [{ value, label: "Custom order" }, ...options]} />;
}

/** Active or archived sessions. Nothing when nothing is archived. */
export function ArchivedChip({ count, shown, onToggle }: { count: number; shown: boolean; onToggle: () => void }) {
  return (
    <FilterChips label="Show sessions" value={shown ? "archived" : "active"} onChange={(v) => { if ((v === "archived") !== shown) onToggle(); }} allValue="active"
      options={[{ value: "active", label: "Active" }, { value: "archived", label: "Archived", count }]} />
  );
}

/** ⋯ menu: export the rows on screen, and copy a link to this exact view. */
export function SessionsMoreMenu({ onExport, exportCount }: { onExport: () => void; exportCount: number }) {
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      setCopied("yes");
    } catch (err) {
      console.warn("copy sessions view link failed", err);
      setCopied("failed");
    }
    setTimeout(() => setCopied(null), COPIED_MS);
  };
  return (
    <Popover label="More session actions" align="end" trigger={(p) => (
      <button type="button" {...p} aria-label="More session actions" className={cn("inline-flex size-11 items-center justify-center rounded-md border sm:size-8 hover:bg-accent aria-expanded:bg-accent", FOCUS)}>
        <Ellipsis aria-hidden className="size-4" />
      </button>
    )}>
      <div role="menu" aria-label="More session actions" className="flex w-60 flex-col p-1">
        <button type="button" role="menuitem" disabled={!exportCount} onClick={onExport} className={cn(ITEM, "disabled:opacity-50")}><Download aria-hidden className="size-4" />Export {fmtInt(exportCount)} on screen as CSV</button>
        <button type="button" role="menuitem" onClick={() => void copyLink()} className={ITEM}><Link2 aria-hidden className="size-4" />{copied === "yes" ? "Link copied" : copied === "failed" ? "Couldn't copy the link" : "Copy link to this view"}</button>
      </div>
    </Popover>
  );
}
