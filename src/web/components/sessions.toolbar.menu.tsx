import { useState } from "react";
import { Archive, ArrowDownUp, Download, Ellipsis, Link2, Settings, X } from "lucide-react";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { settingsHref } from "@/lib/settings.routes.ts";

const FIELD = "h-11 rounded-md border border-input bg-transparent text-sm outline-hidden focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:h-8 dark:bg-input/30";
const ITEM = "flex min-h-11 w-full items-center gap-2 rounded-sm px-2 text-left text-sm outline-hidden hover:bg-accent focus-visible:bg-accent sm:min-h-8";
const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
/** How long "Link copied" stays in the menu. */
const COPIED_MS = 2000;

/** Sort menu: one select of named orders ("Most expensive"); `value` is "key:dir". */
export function SortSelect({ value, options, onChange }: { value: string; options: readonly { value: string; label: string }[]; onChange: (v: string) => void }) {
  const known = options.some((o) => o.value === value);
  return (
    <label className="flex items-center gap-2 text-sm text-muted-foreground">
      <ArrowDownUp aria-hidden className="size-4" />
      <span className="sr-only">Sort</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} className={cn(FIELD, "px-2 text-foreground")}>
        {!known && <option value={value}>Custom order</option>}
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  );
}

/** The archived view as a filter chip: "Archived 14" switches it on; on, the chip shows an × to switch it off. Hidden when nothing is archived. */
export function ArchivedChip({ count, shown, onToggle }: { count: number; shown: boolean; onToggle: () => void }) {
  if (!count && !shown) return null;
  return (
    <button type="button" onClick={onToggle} aria-pressed={shown} title={shown ? "Back to active sessions" : "Show archived sessions"}
      className={cn("inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs max-sm:min-h-11", shown ? "border-primary/40 bg-primary/10 text-foreground" : "border-dashed text-muted-foreground hover:bg-accent hover:text-foreground", FOCUS)}>
      <Archive aria-hidden className="size-3.5" />
      Archived
      <span className="tabular-nums">{fmtInt(count)}</span>
      {shown && <X aria-hidden className="size-3" />}
    </button>
  );
}

/** ⋯ menu: export the rows on screen, copy a link to this exact view, and the auto-archive setting (which lives in Settings › General). */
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
        <a role="menuitem" href={settingsHref(undefined, { focus: "archive" })} className={ITEM}><Settings aria-hidden className="size-4" />Auto-archive settings…</a>
      </div>
    </Popover>
  );
}
