import type { DragEvent, ReactNode } from "react";
import { ChevronRight, Ellipsis } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import { LIMITS } from "@/lib/workspace.sidebar.ops.ts";
import { statesOf, type GroupNode } from "@/lib/workspace.sidebar.model.ts";
import { BG_CLASS, bgStyle } from "@/components/workspace.projects.tagdrop.tsx";
import { HiddenMarks, markOfAll, spoken, StateMark, UnreadCount, unreadIn }from "@/components/workspace.projects.mark.tsx";
import { DragHandle, DropLine, SWATCH, TREE_ITEM, TREE_ROW, type RowHandlers } from "@/components/workspace.projects.row.tsx";
import { GROUP_BOX, GROUP_HEAD, GROUP_HEAD_HOVER, LIST } from "@/components/workspace.projects.box.ts";
import { ROW_MORE, ROW_ROOM } from "@/components/workspace.recents.parts.tsx";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    ungrouped: "Ungrouped", item: (name: string, count: number, mark: string) => `${name}, ${count} project${count === 1 ? "" : "s"}${mark}`,
    name: "Group name", more: (name: string) => `More for group ${name}`, dragHere: "Drag a project here, or use a project's menu › Move to group.", none: "No projects in this group.",
  },
  {
    ungrouped: "Tanpa grup", item: (name, count, mark) => `${name}, ${fmtInt(count)} proyek${mark}`,
    name: "Nama grup", more: (name) => `Menu grup ${name}`, dragHere: "Seret proyek ke sini, atau pakai menu proyek › Pindahkan ke grup.", none: "Belum ada proyek di grup ini.",
  },
);

// A group header of the sidebar tree: colour dot, bold name, count, aggregate markers; click or ←/→ folds it, double-click
// or F2 renames it inline, and it is both a drag handle (reorder groups) and a drop target (move a project into it).

/** Key of a group in folded lists and tree ids; Ungrouped is "". */
export const groupKey = (g: GroupNode) => g.group?.id ?? "";

export interface GroupDrag {
  draggable: boolean;
  onDragStart: (e: DragEvent, key: string) => void;
  onDragOver: (e: DragEvent, key: string) => void;
  onDrop: (e: DragEvent, key: string) => void;
  onDragEnd: () => void;
  /** Where the drop line or highlight goes for this header. */
  stateOf: (key: string) => { edge: "before" | "after" | null; into: boolean };
}

/** What an edited name comes to: the name to save (null = keep the old one), and whether the owner gave none (Esc, or an empty box). */
export const nameOutcome = (typed: string, was: string, save: boolean): { name: string | null; none: boolean } => {
  const v = typed.trim();
  return { name: save && v && v !== was ? v : null, none: !save || !v };
};

/** Inline name box: Enter or blur saves, Esc cancels. */
export function GroupNameField({ name, label, onDone }: { name: string; label: string; onDone: (name: string | null, none: boolean) => void }) {
  const done = (el: HTMLInputElement, save: boolean) => { const r = nameOutcome(el.value, name, save); onDone(r.name, r.none); };
  return (
    <input autoFocus aria-label={label} defaultValue={name} maxLength={LIMITS.name} onFocus={(e) => e.currentTarget.select()} onBlur={(e) => done(e.currentTarget, true)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") done(e.currentTarget, true); else if (e.key === "Escape") { e.preventDefault(); done(e.currentTarget, false); } }}
      className="h-7 min-w-0 flex-1 rounded border bg-background px-1.5 text-[13px] font-semibold outline-hidden focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30" />
  );
}

export function GroupHeader({ g, open, renaming, editable, single, h, drag, onToggle, onRename, onStartRename, onMenu, children }: {
  g: GroupNode; open: boolean; renaming: boolean; editable: boolean; /** The only list (no groups made yet): no header row. */ single: boolean;
  h: RowHandlers; drag?: GroupDrag; onToggle: () => void; onRename: (name: string | null, none: boolean) => void; onStartRename: () => void;
  onMenu: (at: { x: number; y: number }) => void; children: ReactNode;
}) {
  const key = groupKey(g);
  const id = `group:${key}`;
  const t = SAY();
  const name = g.group?.name ?? t.ungrouped;
  const st = drag?.stateOf(key) ?? { edge: null, into: false };
  if (single) return <>{children}</>;
  const hint = `${id}-hint`;
  const mark = markOfAll(g.markers);
  const menu = !!g.group && editable;
  return (
    <li role="treeitem" aria-level={1} aria-expanded={open} aria-label={t.item(name, g.count, spoken(mark))}
      aria-describedby={open && g.count === 0 ? hint : undefined} data-tree-id={id} tabIndex={h.focusId === id ? 0 : -1} onFocus={(e) => { if (e.target === e.currentTarget) h.onFocusItem(id); }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onToggle(); }
        else if (e.key === "F2" && g.group && editable) { e.preventDefault(); onStartRename(); }
        else if (g.group && editable && (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))) { e.preventDefault(); const r = e.currentTarget.getBoundingClientRect(); onMenu({ x: r.left + 24, y: r.top + 32 }); }
      }}
      className={cn(TREE_ITEM, GROUP_BOX, st.into && "bg-primary/10 ring-2 ring-primary/50")}>
      {/* The box's top strip stays in sight while its projects scroll; opaque, so they pass under it. */}
      <div className={cn("sticky top-0 z-[5]", GROUP_HEAD, open && "rounded-b-none")}>
        <div draggable={!!drag?.draggable && !!g.group && !renaming} onDragStart={drag && ((e) => drag.onDragStart(e, key))} onDragOver={drag && ((e) => drag.onDragOver(e, key))}
          onDrop={drag && ((e) => drag.onDrop(e, key))} onDragEnd={drag?.onDragEnd}
          onClick={onToggle} onDoubleClick={g.group && editable ? (e) => { e.preventDefault(); onStartRename(); } : undefined}
          onContextMenu={g.group && editable ? (e) => { e.preventDefault(); onMenu({ x: e.clientX, y: e.clientY }); } : undefined}
          style={bgStyle(g.group?.bg)} className={cn(TREE_ROW, GROUP_HEAD_HOVER, "rounded-lg font-semibold", open && "rounded-b-none", menu && !renaming && ROW_ROOM, g.group?.bg && BG_CLASS)}>
          {drag?.draggable && g.group && !renaming && <DragHandle />}
          <ChevronRight aria-hidden className={cn("size-3.5 flex-none text-muted-foreground motion-safe:transition-transform", open && "rotate-90")} />
          {g.group ? <span aria-hidden className={cn("size-2.5 flex-none rounded-full ring-2 ring-background", SWATCH[g.group.color])} /> : <span aria-hidden className="size-2.5 flex-none rounded-full border border-dashed border-muted-foreground" />}
          {renaming && g.group ? <GroupNameField name={name} label={t.name} onDone={onRename} /> : <span className={cn("min-w-0 truncate", !g.group && "text-muted-foreground")}>{name}</span>}
          <span className="flex-none text-[11px] font-normal text-muted-foreground tabular-nums">{g.count}</span>
          <span className="flex-1" />
          {open ? mark && <StateMark mark={mark} alone /> : <HiddenMarks states={g.projects.flatMap(statesOf)} />}
          {g.markers.unread && <UnreadCount n={unreadIn(g.projects)} />}
          {menu && !renaming && (
            <button type="button" tabIndex={-1} aria-label={t.more(name)} onClick={(e) => { e.stopPropagation(); onMenu({ x: e.clientX, y: e.clientY }); }} className={ROW_MORE}><Ellipsis aria-hidden className="size-3.5" /></button>
          )}
        </div>
        {/* On the strip, which stays in sight however long the group is. */}
        <DropLine edge={st.edge} />
      </div>
      {open && g.count > 0 && <ul role="group" className={LIST}>{children}</ul>}
      {/* An empty group has no children to list: the hint describes the group item instead of posing as one. */}
      {open && g.count === 0 && <p id={hint} className="px-3 py-1.5 pl-8 text-xs text-muted-foreground">{editable ? t.dragHere : t.none}</p>}
    </li>
  );
}
