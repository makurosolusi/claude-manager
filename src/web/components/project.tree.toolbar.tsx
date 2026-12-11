import type { ReactNode } from "react";
import { ChevronsDownUp, ChevronsUpDown, EyeOff, Hourglass, LayoutGrid, List, ListTree, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import type { ProjectsMode } from "@/lib/projects.table.ts";
import { SORT_CHOICES } from "@/lib/projects.view.ts";

const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
const BTN = `inline-flex h-10 max-sm:min-h-11 items-center gap-1.5 rounded-md px-2.5 text-sm whitespace-nowrap sm:h-8 ${FOCUS}`;
const VIEWS = [{ v: "grid", label: "Grid", icon: LayoutGrid }, { v: "list", label: "List", icon: List }, { v: "tree", label: "Tree", icon: ListTree }] as const;

function Toggle({ on, icon: Icon, onClick, children }: { on: boolean; icon: LucideIcon; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={cn(BTN, "border", on ? "border-ring bg-accent text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground")}>
      <Icon aria-hidden className="size-4" />
      {children}
    </button>
  );
}

interface Props {
  mode: ProjectsMode;
  onMode: (m: Partial<ProjectsMode>) => void;
  sort: string;
  onSort: (key: string, dir: "asc" | "desc") => void;
  tempCount: number;
  hiddenCount: number | undefined;
  onExpandAll?: () => void;
  onCollapseAll?: () => void;
  /** Read-only badge or permission error, shown at the end. */
  status?: ReactNode;
}

/** Layout row of Projects: Grid | List | Tree, sort, the temporary-folders note, Hidden, Expand / Collapse all (tree) and the write status. */
export function ProjectsModeBar({ mode, onMode, sort, onSort, tempCount, hiddenCount, onExpandAll, onCollapseAll, status }: Props) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div role="group" aria-label="Layout" className="inline-flex rounded-md border bg-muted/40 p-0.5">
        {VIEWS.map(({ v, label, icon: Icon }) => (
          <button key={v} type="button" aria-pressed={mode.view === v} onClick={() => onMode({ view: v })}
            className={cn("inline-flex h-9 max-sm:min-h-11 items-center gap-1.5 rounded-sm px-3 text-sm font-medium sm:h-7", FOCUS, mode.view === v ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground")}>
            <Icon aria-hidden className="size-4" />
            {label}
          </button>
        ))}
      </div>
      <label className="flex items-center gap-2 text-sm text-muted-foreground">
        Sort
        <select value={SORT_CHOICES.some((c) => c.id === sort) ? sort : ""} onChange={(e) => { const c = SORT_CHOICES.find((x) => x.id === e.target.value); if (c) onSort(c.id, c.dir); }}
          className={cn("h-10 rounded-md border border-input bg-transparent px-2 text-sm text-foreground max-sm:min-h-11 sm:h-8 dark:bg-input/30", FOCUS)}>
          {!SORT_CHOICES.some((c) => c.id === sort) && <option value="" disabled>Column</option>}
          {SORT_CHOICES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
      </label>
      {tempCount > 0 && !mode.hidden && (
        <button type="button" aria-pressed={mode.temp} onClick={() => onMode({ temp: !mode.temp })} className={cn(BTN, "text-muted-foreground hover:bg-accent hover:text-foreground")}>
          <Hourglass aria-hidden className="size-4" />
          {mode.temp ? "Showing " : ""}{plural(tempCount, "temporary or removed folder")}{mode.temp ? "" : " hidden"} · <span className="text-foreground underline underline-offset-2">{mode.temp ? "Hide" : "Show"}</span>
        </button>
      )}
      <Toggle on={mode.hidden} icon={EyeOff} onClick={() => onMode({ hidden: !mode.hidden })}>Hidden{hiddenCount !== undefined && ` (${fmtInt(hiddenCount)})`}</Toggle>
      {onExpandAll && onCollapseAll && (
        <span className="inline-flex items-center">
          <button type="button" onClick={onExpandAll} className={cn(BTN, "text-muted-foreground hover:bg-accent hover:text-foreground")}><ChevronsUpDown aria-hidden className="size-4" />Expand all</button>
          <button type="button" onClick={onCollapseAll} className={cn(BTN, "text-muted-foreground hover:bg-accent hover:text-foreground")}><ChevronsDownUp aria-hidden className="size-4" />Collapse all</button>
        </span>
      )}
      {status && <span className="sm:ml-auto">{status}</span>}
    </div>
  );
}
