import { useState } from "react";
import { ArrowDownUp, Download, Ellipsis, Link2 } from "lucide-react";
import { ChoiceMenu } from "@/components/choice.menu.tsx";
import { FilterChips } from "@/components/filter.chips.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const ITEM = "flex min-h-11 w-full items-center gap-2 rounded-sm px-2 text-left text-sm outline-hidden hover:bg-accent focus-visible:bg-accent sm:min-h-8";
const FOCUS = "focus-ring";
/** How long "Link copied" stays in the menu. */
const COPIED_MS = 2000;

const SAY = words(
  {
    sort: "Sort", custom: "Custom order", show: "Show sessions", active: "Active", archived: "Archived", more: "More session actions",
    export: (n: string) => `Export ${n} on screen as CSV`, copied: "Link copied", failed: "Couldn't copy the link", copy: "Copy link to this view",
  },
  {
    sort: "Urutkan", custom: "Urutan sendiri", show: "Tampilkan session", active: "Aktif", archived: "Diarsipkan", more: "Aksi session lainnya",
    export: (n) => `Ekspor ${n} yang tampil sebagai CSV`, copied: "Link disalin", failed: "Link tidak bisa disalin", copy: "Salin link ke tampilan ini",
  },
);

/** Sort menu: one select of named orders ("Most expensive"); `value` is "key:dir". */
export function SortSelect({ value, options, onChange }: { value: string; options: readonly { value: string; label: string }[]; onChange: (v: string) => void }) {
  const known = options.some((o) => o.value === value);
  return <ChoiceMenu label={SAY().sort} icon={ArrowDownUp} value={value} onChange={onChange} options={known ? options : [{ value, label: SAY().custom }, ...options]} />;
}

/** Active or archived sessions. Nothing when nothing is archived. */
export function ArchivedChip({ count, shown, onToggle }: { count: number; shown: boolean; onToggle: () => void }) {
  return (
    <FilterChips label={SAY().show} value={shown ? "archived" : "active"} onChange={(v) => { if ((v === "archived") !== shown) onToggle(); }} allValue="active"
      options={[{ value: "active", label: SAY().active }, { value: "archived", label: SAY().archived, count }]} />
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
    <Popover label={SAY().more} align="end" trigger={(p) => (
      <button type="button" {...p} aria-label={SAY().more} className={cn("inline-flex size-11 items-center justify-center rounded-md border sm:size-8 hover:bg-accent aria-expanded:bg-accent", FOCUS)}>
        <Ellipsis aria-hidden className="size-4" />
      </button>
    )}>
      <div role="menu" aria-label={SAY().more} className="flex w-60 flex-col p-1">
        <button type="button" role="menuitem" disabled={!exportCount} onClick={onExport} className={cn(ITEM, "disabled:opacity-50")}><Download aria-hidden className="size-4" />{SAY().export(fmtInt(exportCount))}</button>
        <button type="button" role="menuitem" onClick={() => void copyLink()} className={ITEM}><Link2 aria-hidden className="size-4" />{copied === "yes" ? SAY().copied : copied === "failed" ? SAY().failed : SAY().copy}</button>
      </div>
    </Popover>
  );
}
