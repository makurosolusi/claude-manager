import { cn } from "@/lib/cn.ts";
import { plural } from "@/lib/format.ts";
import { isLoud, type ProjectNode } from "@/lib/workspace.sidebar.model.ts";
import { FoldArrow, ProjectRow, TREE_ITEM, TREE_ROW, type RowHandlers } from "@/components/workspace.projects.row.tsx";

// The "Temporary & removed" group at the bottom of the tree: projects in temp folders or whose folder is gone, folded by default.

export const TEMP_TREE_ID = "group:~temp";
export const TEMP_TITLE = "Temporary & removed";

interface Props { items: readonly ProjectNode[]; open: boolean; onToggle: () => void; selected: string | undefined; now: number; h: RowHandlers }

export function TempGroup({ items, open, onToggle, selected, now, h }: Props) {
  return (
    <li role="treeitem" aria-level={1} aria-expanded={open} aria-label={`${TEMP_TITLE}, ${plural(items.length, "project")}${items.some(isLoud) ? ", something is going on there" : ""}`} data-tree-id={TEMP_TREE_ID}
      tabIndex={h.focusId === TEMP_TREE_ID ? 0 : -1} onFocus={(e) => { if (e.target === e.currentTarget) h.onFocusItem(TEMP_TREE_ID); }}
      onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onToggle(); } }}
      className={cn(TREE_ITEM, "rounded-lg")}>
      <div onClick={onToggle} className={cn(TREE_ROW, "text-muted-foreground")}>
        <FoldArrow open={open} />
        <span className="min-w-0 truncate">{TEMP_TITLE} <span className="tabular-nums">({items.length})</span></span>
      </div>
      {open && <ul role="group" className="flex flex-col gap-px pl-2">{items.map((p) => <ProjectRow key={p.root.id} node={p} level={2} selected={selected} now={now} h={h} />)}</ul>}
    </li>
  );
}
