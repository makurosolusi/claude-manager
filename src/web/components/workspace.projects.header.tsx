import { Bell, ChevronsLeft, FolderOpen, FolderPlus, LayoutGrid, ListFilter, Tags } from "lucide-react";
import { Popover } from "@/components/ui/popover.tsx";
import { ICON_BTN, MENU_ITEM } from "@/components/workspace.header.tsx";
import { OpenFolderButton } from "@/components/workspace.open.folder.tsx";
import type { FolderDialogKind } from "@/components/workspace.folder.dialogs.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";
import { hasNativeBridge } from "@/lib/native.bridge.ts";
import { filterCount, shortAgo, type AttentionItem, type Filters, type SortMode, type StatusFilter } from "@/lib/workspace.sidebar.model.ts";
import type { SidebarGroup } from "@/lib/workspace.sidebar.ops.ts";

// The pane header, as in Orca: title with the collapse control, then the attention bell (count), the filter button
// (badge = active filters), Open folder…, New project… and New group.

const BADGE = "absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold leading-none";
const STATUS: { id: StatusFilter; label: string }[] = [{ id: "working", label: "Working" }, { id: "needs", label: "Needs you" }, { id: "idle", label: "Idle" }];
const SORTS: { id: SortMode; label: string }[] = [{ id: "manual", label: "Manual (drag)" }, { id: "name", label: "Name" }];
const IDLE_DAYS = [3, 7, 30];
const CHECK_ROW = "flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-sm px-2 text-sm hover:bg-surface-hover sm:min-h-8";

function Inbox({ items, now, onOpen }: { items: AttentionItem[]; now: number; onOpen: (a: AttentionItem) => void }) {
  const needs = items.filter((a) => a.kind === "needs").length;
  return (
    <Popover label="Needs your attention" align="end" trigger={(p) => (
      <button type="button" {...p} aria-label={`Attention: ${items.length} item${items.length === 1 ? "" : "s"}`} aria-keyshortcuts="Alt+N" className={cn(ICON_BTN, "relative")}>
        <Bell aria-hidden className="size-4" />
        {items.length > 0 && <span aria-hidden className={cn(BADGE, needs ? "bg-amber-500 text-black" : "bg-primary text-primary-foreground")}>{items.length}</span>}
      </button>
    )}>
      <div className="w-80 py-1">
        <p className="px-3 py-1.5 text-xs font-medium text-muted-foreground">Needs you, then finished while you were away</p>
        <div role="menu" aria-label="Attention" className="max-h-80 overflow-y-auto">
          {items.map((a) => (
            <button key={a.chat} type="button" role="menuitem" onClick={(e) => { (e.currentTarget.closest("[popover]") as HTMLElement | null)?.hidePopover(); onOpen(a); }} className={cn(MENU_ITEM, "gap-2.5")}>
              <span aria-hidden className={cn("size-2 flex-none rounded-full", a.kind === "needs" ? "bg-amber-500" : "bg-primary")} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium">{a.title}</span>
                <span className="truncate text-xs text-muted-foreground">{a.project} · {a.kind === "needs" ? "needs you" : "finished"}</span>
              </span>
              <span className="flex-none text-[11px] text-muted-foreground">{shortAgo(a.at, now)}</span>
            </button>
          ))}
          {items.length === 0 && <p className="px-3 py-3 text-sm text-muted-foreground">Nothing needs you right now.</p>}
        </div>
      </div>
    </Popover>
  );
}

/** The last folder name of a project id (real or masked path), for a removed project that no longer has a row. */
const folderOf = (id: string) => id.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || id;

interface FilterProps { filters: Filters; sort: SortMode; groups: SidebarGroup[]; removed: string[]; editable: boolean; onFilters: (f: Filters) => void; onSort: (s: SortMode) => void; onRestore: (id: string) => void; onSortRecent?: () => void }

function FilterMenu({ filters, sort, groups, removed, editable, onFilters, onSort, onRestore, onSortRecent }: FilterProps) {
  const n = filterCount(filters);
  const toggle = (s: StatusFilter) => onFilters({ ...filters, status: filters.status.includes(s) ? filters.status.filter((x) => x !== s) : [...filters.status, s] });
  return (
    <Popover label="Filter and sort projects" align="end" trigger={(p) => (
      <button type="button" {...p} aria-label={n ? `Filters: ${n} on` : "Filter and sort"} className={cn(ICON_BTN, "relative")}>
        <ListFilter aria-hidden className="size-4" />
        {n > 0 && <span aria-hidden className={cn(BADGE, "bg-primary text-primary-foreground")}>{n}</span>}
      </button>
    )}>
      <div className="flex w-60 flex-col gap-2 p-2 text-sm">
        <fieldset><legend className="px-2 pb-1 text-xs font-medium text-muted-foreground">Status</legend>
          {STATUS.map((s) => <label key={s.id} className={CHECK_ROW}><input type="checkbox" checked={filters.status.includes(s.id)} onChange={() => toggle(s.id)} />{s.label}</label>)}
        </fieldset>
        {groups.length > 0 && (
          <label className="flex flex-col gap-1 px-2"><span className="text-xs font-medium text-muted-foreground">Group</span>
            <select value={filters.group ?? "*"} onChange={(e) => onFilters({ ...filters, group: e.target.value === "*" ? null : e.target.value })} className="h-8 rounded-md border bg-background px-1 max-sm:h-11">
              <option value="*">All groups</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}<option value="">Ungrouped</option>
            </select>
          </label>
        )}
        <label className="flex flex-col gap-1 px-2"><span className="text-xs font-medium text-muted-foreground">Hide idle projects</span>
          <select value={filters.idleDays ?? 0} onChange={(e) => onFilters({ ...filters, idleDays: Number(e.target.value) || null })} className="h-8 rounded-md border bg-background px-1 max-sm:h-11">
            <option value={0}>Show all</option>{IDLE_DAYS.map((d) => <option key={d} value={d}>Idle over {d} days</option>)}
          </select>
        </label>
        <fieldset><legend className="px-2 pb-1 text-xs font-medium text-muted-foreground">Sort</legend>
          {SORTS.map((s) => <label key={s.id} className={CHECK_ROW}><input type="radio" name="cm-sidebar-sort" checked={sort === s.id} onChange={() => onSort(s.id)} />{s.label}</label>)}
          {editable && onSortRecent && (
            <button type="button" onClick={(e) => { (e.currentTarget.closest("[popover]") as HTMLElement | null)?.hidePopover(); onSortRecent(); }}
              title="Puts projects and chats in order of recent activity once; after that they stay where they are" className={cn(CHECK_ROW, "text-primary")}>Sort by recent activity</button>
          )}
        </fieldset>
        {removed.length > 0 && (
          <fieldset><legend className="px-2 pb-1 text-xs font-medium text-muted-foreground">Removed projects</legend>
            {removed.map((id) => (
              <div key={id} className="flex min-h-11 items-center gap-2 px-2 text-sm sm:min-h-8">
                <span className="min-w-0 flex-1 truncate" title={id}>{folderOf(id)}</span>
                {editable && <button type="button" aria-label={`Restore ${folderOf(id)}`} onClick={() => onRestore(id)} className="rounded px-1.5 py-0.5 font-medium text-primary hover:bg-accent">Restore</button>}
              </div>
            ))}
          </fieldset>
        )}
        {n > 0 && <button type="button" onClick={() => onFilters({ status: [], group: null, idleDays: null })} className="h-8 rounded-md border text-sm hover:bg-accent max-sm:h-11">Clear filters</button>}
      </div>
    </Popover>
  );
}

export interface HeaderProps {
  attention: AttentionItem[]; now: number; filters: Filters; sort: SortMode; groups: SidebarGroup[]; editable: boolean;
  /** Project ids the owner removed from the Workspace, listed under the filter menu with Restore. */ removed?: string[]; onRestore?: (id: string) => void;
  onFilters: (f: Filters) => void; onSort: (s: SortMode) => void; onOpenItem: (a: AttentionItem) => void;
  /** "Sort by recent activity": writes the current activity order as the manual order, once. */ onSortRecent?: () => void;
  /** Opens the Workspace board in browse mode (absent: no button). */ onBoard?: () => void;
  onCollapse?: () => void; onNewGroup: () => void; onFolder?: (kind: FolderDialogKind) => void; onNavigate: () => void;
}

export function ProjectsHeader(p: HeaderProps) {
  const tip = (label: string, kbd?: string) => <span className="flex items-center gap-2">{label}{kbd && <kbd className="font-sans text-muted-foreground">{kbd}</kbd>}</span>;
  return (
    <div className="flex h-11 flex-none items-center gap-0.5 px-2 max-lg:h-14 max-lg:pr-14">
      {p.onCollapse
        ? <Tooltip side="bottom" content={tip("Collapse projects", "⌘⇧\\")}><button type="button" onClick={p.onCollapse} aria-label="Collapse projects" aria-keyshortcuts="Meta+Shift+\" className={ICON_BTN}><ChevronsLeft aria-hidden className="size-4" /></button></Tooltip>
        : null}
      <h2 className="min-w-0 flex-1 truncate px-1 text-sm font-semibold text-muted-foreground max-sm:sr-only">Projects</h2><span aria-hidden className="flex-1 sm:hidden" />
      <Inbox items={p.attention} now={p.now} onOpen={p.onOpenItem} />
      <FilterMenu filters={p.filters} sort={p.sort} groups={p.groups} removed={p.removed ?? []} editable={p.editable} onFilters={p.onFilters} onSort={p.onSort} onRestore={p.onRestore ?? (() => undefined)} onSortRecent={p.onSortRecent} />
      {p.onFolder && (hasNativeBridge()
        ? <OpenFolderButton onDone={p.onNavigate} className={ICON_BTN}><FolderOpen aria-hidden className="size-4" /><span className="sr-only">Open folder…</span></OpenFolderButton>
        : <Tooltip side="bottom" content={tip("Open folder…", "⌘O")}><button type="button" aria-label="Open folder…" aria-keyshortcuts="Meta+O" onClick={() => { p.onNavigate(); p.onFolder!("open"); }} className={ICON_BTN}><FolderOpen aria-hidden className="size-4" /></button></Tooltip>)}
      {p.onFolder && <Tooltip side="bottom" content="New project…"><button type="button" aria-label="New project…" onClick={() => { p.onNavigate(); p.onFolder!("new"); }} className={ICON_BTN}><FolderPlus aria-hidden className="size-4" /></button></Tooltip>}
      {p.onBoard && <Tooltip side="bottom" content="Workspace board"><button type="button" aria-label="Workspace board" onClick={p.onBoard} className={ICON_BTN}><LayoutGrid aria-hidden className="size-4" /></button></Tooltip>}
      {p.editable && <Tooltip side="bottom" content="New group"><button type="button" aria-label="New group" onClick={p.onNewGroup} className={ICON_BTN}><Tags aria-hidden className="size-4" /></button></Tooltip>}
    </div>
  );
}
