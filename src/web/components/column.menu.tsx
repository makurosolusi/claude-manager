import { Columns3 } from "lucide-react";
import { Popover } from "@/components/ui/popover.tsx";
import type { Density } from "@/lib/table.prefs.ts";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { view: "View", options: "View options", columns: "Columns", density: "Density", compact: "Compact 36px", comfortable: "Comfortable 44px" },
  { view: "Tampilan", options: "Opsi tampilan", columns: "Kolom", density: "Kerapatan", compact: "Rapat 36px", comfortable: "Longgar 44px" },
);
const DENSITIES: readonly Density[] = ["compact", "comfortable"];

export interface ColumnMenuProps {
  columns: { id: string; label: string; visible: boolean }[];
  onToggle(id: string): void;
  density: Density;
  onDensity(d: Density): void;
}

/** "View" popover: column visibility checkboxes plus a row-density radio group. */
export function ColumnMenu({ columns, onToggle, density, onDensity }: ColumnMenuProps) {
  const row = "flex min-h-11 cursor-pointer items-center gap-2 rounded-sm px-2 text-sm hover:bg-accent sm:min-h-8";
  const t = SAY();
  return (
    <Popover
      label={t.options}
      align="end"
      trigger={(p) => (
        <button
          type="button"
          {...p}
          className={cn(
            "inline-flex h-11 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-sm outline-hidden sm:h-8",
            "hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-expanded:bg-accent",
          )}
        >
          <Columns3 aria-hidden className="size-4" />
          <span className="max-sm:sr-only">{t.view}</span>
        </button>
      )}
    >
      <fieldset className="p-1">
        <legend className="px-2 py-1.5 text-xs font-medium text-muted-foreground">{t.columns}</legend>
        {columns.map((c) => (
          <label key={c.id} className={row}>
            <input type="checkbox" checked={c.visible} onChange={() => onToggle(c.id)} className="size-4 accent-primary" />
            {c.label}
          </label>
        ))}
      </fieldset>
      <fieldset className="border-t p-1">
        <legend className="px-2 py-1.5 text-xs font-medium text-muted-foreground">{t.density}</legend>
        {DENSITIES.map((d) => (
          <label key={d} className={row}>
            <input type="radio" name="cm-density" checked={density === d} onChange={() => onDensity(d)} className="size-4 accent-primary" />
            {t[d]}
          </label>
        ))}
      </fieldset>
    </Popover>
  );
}
