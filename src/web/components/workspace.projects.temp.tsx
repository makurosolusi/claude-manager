import { Brush, ChevronRight, Loader2 } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import { plural } from "@/lib/format.ts";
import type { ProjectNode } from "@/lib/workspace.sidebar.model.ts";
import { Item, ProjectRow, TREE_ITEM, TREE_ROW, type RowHandlers } from "@/components/workspace.projects.row.tsx";

// The "Temporary & removed" group at the bottom of the tree: projects in temp folders or whose folder is gone, folded by
// default. "Clean up now" (header button, or the first row when open for the keyboard) runs the worktree cleanup.

export const TEMP_TREE_ID = "group:~temp";
export const TEMP_TITLE = "Temporary & removed";

interface Props {
  items: readonly ProjectNode[]; open: boolean; onToggle: () => void; cleaning: boolean; onClean?: () => void;
  selected: string | undefined; chatId: string | undefined; now: number; h: RowHandlers;
}

export function TempGroup({ items, open, onToggle, cleaning, onClean, selected, chatId, now, h }: Props) {
  const working = items.some((p) => p.markers.working || p.markers.needs);
  return (
    <li role="treeitem" aria-level={1} aria-expanded={open} aria-label={`${TEMP_TITLE}, ${plural(items.length, "project")}${working ? ", something is running" : ""}`} data-tree-id={TEMP_TREE_ID}
      tabIndex={h.focusId === TEMP_TREE_ID ? 0 : -1} onFocus={(e) => { if (e.target === e.currentTarget) h.onFocusItem(TEMP_TREE_ID); }}
      onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onToggle(); } }}
      className={cn(TREE_ITEM, "rounded-lg")}>
      <div onClick={onToggle} className={cn(TREE_ROW, "mt-2 font-semibold text-muted-foreground")}>
        <ChevronRight aria-hidden className={cn("size-3.5 flex-none motion-safe:transition-transform", open && "rotate-90")} />
        <span className="min-w-0 truncate">{TEMP_TITLE}</span>
        <span className="flex-none text-[11px] font-normal tabular-nums">{items.length}</span>
        <span className="flex-1" />
        {onClean && (
          <button type="button" tabIndex={-1} disabled={cleaning} aria-label="Clean up now: remove finished worktrees" onClick={(e) => { e.stopPropagation(); onClean(); }}
            className="inline-flex h-6 flex-none items-center gap-1 rounded px-1.5 text-[11px] font-normal hover:bg-accent disabled:opacity-60">
            {cleaning ? <Loader2 aria-hidden className="size-3 motion-safe:animate-spin" /> : <Brush aria-hidden className="size-3" />}Clean up now
          </button>
        )}
      </div>
      {open && (
        <ul role="group" className="flex flex-col gap-px pl-2">
          {onClean && <Item id="temp:clean" level={2} label="Clean up now: remove finished worktrees" h={h} onActivate={onClean} className="h-7 pl-6 text-[11px] text-muted-foreground max-sm:h-11">Clean up now</Item>}
          {items.map((p) => <ProjectRow key={p.root.id} node={p} level={2} selected={selected} chatId={chatId} now={now} h={h} />)}
        </ul>
      )}
    </li>
  );
}
