import type { ReactNode } from "react";
import { ChevronsDownUp, ChevronsUpDown, EyeOff, Hourglass, List, ListTree, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import type { ProjectsMode } from "@/lib/projects.table.ts";

const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
const BTN = `inline-flex h-10 max-sm:min-h-11 items-center gap-1.5 rounded-md px-2.5 text-sm whitespace-nowrap sm:h-8 ${FOCUS}`;

function Toggle({ on, icon: Icon, onClick, children }: { on: boolean; icon: LucideIcon; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={cn(BTN, "border", on ? "border-ring bg-accent text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground")}>
      <Icon aria-hidden className="size-4" />
      {children}
    </button>
  );
}

const VIEWS = [{ v: "tree", label: "Tree", icon: ListTree }, { v: "list", label: "List", icon: List }] as const;

interface Props {
  mode: ProjectsMode;
  onMode: (m: Partial<ProjectsMode>) => void;
  tempCount: number;
  hiddenCount: number | undefined;
  onExpandAll?: () => void;
  onCollapseAll?: () => void;
  /** Read-only badge or permission error, shown at the end. */
  status?: ReactNode;
}

/** Second toolbar row of Projects: Tree | List, the temp and Hidden toggles, Expand all / Collapse all (tree) and the write status. */
export function ProjectsModeBar({ mode, onMode, tempCount, hiddenCount, onExpandAll, onCollapseAll, status }: Props) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div role="group" aria-label="Layout" className="inline-flex rounded-md border bg-muted/40 p-0.5">
        {VIEWS.map(({ v, label, icon: Icon }) => (
          <button
            key={v}
            type="button"
            aria-pressed={mode.view === v}
            onClick={() => onMode({ view: v })}
            className={cn("inline-flex h-9 max-sm:min-h-11 items-center gap-1.5 rounded-sm px-3 text-sm font-medium sm:h-7", FOCUS, mode.view === v ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground")}
          >
            <Icon aria-hidden className="size-4" />
            {label}
          </button>
        ))}
      </div>
      <Toggle on={mode.temp} icon={Hourglass} onClick={() => onMode({ temp: !mode.temp })}>Show temporary ({fmtInt(tempCount)})</Toggle>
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
