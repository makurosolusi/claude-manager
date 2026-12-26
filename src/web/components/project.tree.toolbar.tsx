import type { ReactNode } from "react";
import { ArrowDownUp, ChevronsDownUp, ChevronsUpDown, EyeOff, Hourglass, LayoutGrid, List, ListTree, type LucideIcon } from "lucide-react";
import { ChoiceMenu } from "@/components/choice.menu.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import type { ProjectsMode } from "@/lib/projects.table.ts";
import { SORT_CHOICES } from "@/lib/projects.view.ts";
import { SELECTED, SELECTED_FILL } from "@/lib/selected.style.ts";
import { words } from "../../lang/lang.ts";

const FOCUS = "focus-ring";
const BTN = `inline-flex h-10 max-sm:min-h-11 items-center gap-1.5 rounded-md px-2.5 text-sm whitespace-nowrap sm:h-8 ${FOCUS}`;
const SAY = words(
  {
    grid: "Grid", list: "List", tree: "Tree", layout: "Layout", sort: "Sort", column: "Column", showing: "Showing ", temps: (n: number) => plural(n, "temporary or removed folder"),
    hiddenTail: " hidden", hide: "Hide", show: "Show", hidden: "Hidden", expandAll: "Expand all", collapseAll: "Collapse all",
  },
  {
    grid: "Kartu", list: "List", tree: "Pohon", layout: "Tampilan", sort: "Urutkan", column: "Kolom", showing: "Menampilkan ", temps: (n) => `${fmtInt(n)} folder sementara atau dihapus`,
    hiddenTail: " disembunyikan", hide: "Sembunyikan", show: "Tampilkan", hidden: "Tersembunyi", expandAll: "Buka semua", collapseAll: "Tutup semua",
  },
);
const VIEWS = [{ v: "grid", icon: LayoutGrid }, { v: "list", icon: List }, { v: "tree", icon: ListTree }] as const;

function Toggle({ on, icon: Icon, onClick, children }: { on: boolean; icon: LucideIcon; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={cn(BTN, "border", on ? SELECTED : "text-muted-foreground hover:bg-accent hover:text-foreground")}>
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
  const t = SAY();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div role="group" aria-label={t.layout} className="inline-flex rounded-md bg-foreground/[0.04] p-0.5">
        {VIEWS.map(({ v, icon: Icon }) => (
          <button key={v} type="button" aria-pressed={mode.view === v} onClick={() => onMode({ view: v })}
            className={cn("inline-flex h-9 max-sm:min-h-11 items-center gap-1.5 rounded-sm px-3 text-sm font-medium sm:h-7", FOCUS, mode.view === v ? SELECTED_FILL : "text-muted-foreground hover:text-foreground")}>
            <Icon aria-hidden className="size-4" />
            {t[v]}
          </button>
        ))}
      </div>
      <ChoiceMenu label={t.sort} showLabel icon={ArrowDownUp} value={SORT_CHOICES.some((c) => c.id === sort) ? sort : "column"}
        options={[...(SORT_CHOICES.some((c) => c.id === sort) ? [] : [{ value: "column", label: t.column }]), ...SORT_CHOICES.map((c) => ({ value: c.id as string, label: c.label }))]}
        onChange={(v) => { const c = SORT_CHOICES.find((x) => x.id === v); if (c) onSort(c.id, c.dir); }} />
      {tempCount > 0 && !mode.hidden && (
        <button type="button" aria-pressed={mode.temp} onClick={() => onMode({ temp: !mode.temp })} className={cn(BTN, "text-muted-foreground hover:bg-accent hover:text-foreground")}>
          <Hourglass aria-hidden className="size-4" />
          {mode.temp ? t.showing : ""}{t.temps(tempCount)}{mode.temp ? "" : t.hiddenTail} · <span className="text-foreground underline underline-offset-2">{mode.temp ? t.hide : t.show}</span>
        </button>
      )}
      <Toggle on={mode.hidden} icon={EyeOff} onClick={() => onMode({ hidden: !mode.hidden })}>{t.hidden}{hiddenCount !== undefined&& ` (${fmtInt(hiddenCount)})`}</Toggle>
      {onExpandAll && onCollapseAll && (
        <span className="inline-flex items-center">
          <button type="button" onClick={onExpandAll} className={cn(BTN, "text-muted-foreground hover:bg-accent hover:text-foreground")}><ChevronsUpDown aria-hidden className="size-4" />{t.expandAll}</button>
          <button type="button" onClick={onCollapseAll} className={cn(BTN, "text-muted-foreground hover:bg-accent hover:text-foreground")}><ChevronsDownUp aria-hidden className="size-4" />{t.collapseAll}</button>
        </span>
      )}
      {status && <span className="sm:ml-auto">{status}</span>}
    </div>
  );
}
