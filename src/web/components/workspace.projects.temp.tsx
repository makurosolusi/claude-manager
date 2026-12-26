import { cn } from "@/lib/cn.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { familyOf, isLoud, type ProjectNode } from "@/lib/workspace.sidebar.model.ts";
import { FoldArrow, ProjectRow, TREE_ITEM, TREE_ROW, type RowHandlers } from "@/components/workspace.projects.row.tsx";
import { markOfAll, StateMark } from "@/components/workspace.projects.mark.tsx";
import { GROUP_BOX, GROUP_HEAD, GROUP_HEAD_HOVER, LIST } from "@/components/workspace.projects.box.ts";

// The "Temporary & removed" group at the bottom of the tree: projects in temp folders or whose folder is gone, folded by default.

export const TEMP_TREE_ID = "group:~temp";
const SAY = words(
  { title: "Temporary & removed", item: (title: string, n: number, loud: boolean) => `${title}, ${plural(n, "project")}${loud ? ", something is going on there" : ""}` },
  { title: "Sementara & dikeluarkan", item: (title, n, loud) => `${title}, ${fmtInt(n)} proyek${loud ? ", ada aktivitas di sana" : ""}` },
);

interface Props { items: readonly ProjectNode[]; /** A box of its own, as the other groups have. */ boxed: boolean; open: boolean; onToggle: () => void; selected: string | undefined; now: number; h: RowHandlers }

export function TempGroup({ items, boxed, open, onToggle, selected, now, h }: Props) {
  const inside = items.flatMap(familyOf);
  const mark = markOfAll({ needs: inside.some((n) => n.markers.needs), failed: inside.some((n) => n.markers.failed), working: inside.some((n) => n.markers.working), unread: false });
  return (
    <li role="treeitem" aria-level={1} aria-expanded={open} aria-label={SAY().item(SAY().title, items.length, items.some(isLoud))} data-tree-id={TEMP_TREE_ID}
      tabIndex={h.focusId === TEMP_TREE_ID ? 0 : -1} onFocus={(e) => { if (e.target === e.currentTarget) h.onFocusItem(TEMP_TREE_ID); }}
      onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onToggle(); } }}
      className={cn(TREE_ITEM, boxed && GROUP_BOX)}>
      <div onClick={onToggle} className={cn(TREE_ROW, boxed && [GROUP_HEAD, GROUP_HEAD_HOVER], boxed && open && "rounded-b-none", "text-muted-foreground")}>
        <FoldArrow open={open} />
        <span className="min-w-0 truncate">{SAY().title}{" "}<span className="tabular-nums">({items.length})</span></span>
        {!open && mark && <span className="ml-auto inline-flex"><StateMark mark={mark} alone /></span>}
      </div>
      {open && <ul role="group" className={LIST}>{items.map((p) => <ProjectRow key={p.root.id} node={p} level={2} selected={selected} now={now} h={h} />)}</ul>}
    </li>
  );
}
