import { Bell, Brush, ChevronsLeft, Ellipsis, FolderOpen, FolderPlus, LayoutGrid, ListFilter, Tags } from "lucide-react";
import { NextChatButton } from "@/components/chat.next.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { closeMenu, ICON_BTN, MENU_ITEM } from "@/components/workspace.header.tsx";
import { MoreEntry } from "@/components/workspace.header.more.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { StateMark, UnreadDot } from "@/components/workspace.projects.mark.tsx";
import { OpenFolderButton } from "@/components/workspace.open.folder.tsx";
import type { FolderDialogKind } from "@/components/workspace.folder.dialogs.tsx";
import { NeedsBadge } from "@/components/needs.badge.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { useNeeds } from "@/lib/needs.store.ts";
import { cn } from "@/lib/cn.ts";
import { plural } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { hasNativeBridge } from "@/lib/native.bridge.ts";
import { filterCount, NO_FILTERS, type AttentionItem, type Filters, type SortMode, type StatusFilter } from "@/lib/workspace.sidebar.model.ts";
import type { SidebarGroup } from "@/lib/workspace.sidebar.ops.ts";
import { FAILED, WAITING } from "@/lib/workspace.sidebar.words.ts";

// The top row of the column: collapse, the bell with the one number of what waits on him, and More, which names everything else with its state: filter and
// sort, Open folder…, New project…, New group, the Workspace board and the worktree clean-up.

const BADGE = "absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold leading-none";
const STATUS: { id: StatusFilter; label: string }[] = [{ id: "working", label: "Working" }, { id: "needs", label: WAITING }, { id: "failed", label: FAILED }, { id: "idle", label: "Idle" }];
const SORTS: { id: SortMode; label: string }[] = [{ id: "manual", label: "My order" }, { id: "newest", label: "Newest first" }, { id: "name", label: "Name" }];
const IDLE_DAYS = [3, 7, 30];
const CHECK_ROW = "flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-sm px-2 text-sm hover:bg-surface-hover sm:min-h-8";
const NEEDS_HREF = hashHref("/managers/needs-you");
const MORE_ID = "workspace-sidebar-more";
const FILTER_ID = "workspace-sidebar-filter";

function Inbox({ items, onOpen }: { items: AttentionItem[]; onOpen: (a: AttentionItem) => void }) {
  const { count, allClear } = useNeeds();
  const finished = items.filter((a) => a.kind !== "needs").length;
  return (
    <Popover label="Needs your attention" align="end" trigger={(p) => (
      <button type="button" {...p} aria-label={`Needs you: ${count || "nothing"}${finished ? `, ${plural(finished, "finished chat")}` : ""}`} aria-keyshortcuts="Alt+N" className={cn(ICON_BTN, "relative")}>
        <Bell aria-hidden className="size-4" />
        <NeedsBadge className="absolute -top-0.5 -right-0.5" />
      </button>
    )}>
      <div className="w-80 max-w-full py-1">
        <p className="px-3 py-1.5 text-xs font-medium text-muted-foreground">Needs you, then finished while you were away</p>
        <div role="menu" aria-label="Attention" className="max-h-80 overflow-y-auto">
          {items.map((a) => (
            <button key={a.chat} type="button" role="menuitem" onClick={(e) => closeMenu(e, () => onOpen(a))} className={cn(MENU_ITEM, "gap-2.5")}>
              {a.kind === "needs" ? <StateMark mark="waiting" /> : <span aria-hidden className="mx-0.5 flex-none"><UnreadDot /></span>}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium">{a.title}</span>
                <span className="truncate text-xs text-muted-foreground">{a.project} · {a.kind === "needs" ? WAITING : "Finished"}</span>
              </span>
              {a.at && <span className="flex-none text-xs text-muted-foreground"><RelativeTime iso={a.at} /></span>}
            </button>
          ))}
          {items.length === 0 && <p className="px-3 py-3 text-sm text-muted-foreground">{allClear ? "Nothing needs you right now." : "No chat waits for you."}</p>}
        </div>
        {count > 0 && <a href={NEEDS_HREF} className="flex min-h-8 items-center px-3 text-xs text-primary hover:underline focus-ring max-sm:min-h-11">See all {count} that need you</a>}
      </div>
    </Popover>
  );
}

/** The last folder name of a project id (real or masked path), for a removed project that no longer has a row. */
const folderOf = (id: string) => id.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || id;

interface FilterProps { filters: Filters; sort: SortMode; groups: SidebarGroup[]; removed: string[]; editable: boolean; onFilters: (f: Filters) => void; onSort: (s: SortMode) => void; onRestore: (id: string) => void }

/** Filter and sort, opened from More: its own trigger is an invisible spot under that button and hands the focus to it. */
function FilterMenu({ filters, sort, groups, removed, editable, onFilters, onSort, onRestore }: FilterProps) {
  const toggle = (s: StatusFilter) => onFilters({ ...filters, status: filters.status.includes(s) ? filters.status.filter((x) => x !== s) : [...filters.status, s] });
  return (
    <Popover label="Filter and sort projects" align="end" trigger={(p) => (
      <button type="button" id={FILTER_ID} tabIndex={-1} aria-hidden="true" onFocus={() => document.getElementById(MORE_ID)?.focus()} {...p} className="pointer-events-none absolute right-0 bottom-0 size-0 overflow-hidden" />
    )}>
      <div className="flex w-60 flex-col gap-2 p-2 text-sm">
        <fieldset><legend className="px-2 pb-1 text-xs font-medium text-muted-foreground">Order of projects and chats</legend>
          {SORTS.map((s) => <label key={s.id} className={CHECK_ROW}><input type="radio" name="cm-sidebar-sort" checked={sort === s.id} onChange={() => onSort(s.id)} />{s.label}</label>)}
        </fieldset>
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
        {filterCount(filters) > 0 && <button type="button" onClick={() => onFilters(NO_FILTERS)} className="h-8 rounded-md border text-sm hover:bg-accent max-sm:h-11">Clear filters</button>}
      </div>
    </Popover>
  );
}

export interface HeaderProps {
  attention: AttentionItem[]; filters: Filters; sort: SortMode; groups: SidebarGroup[]; editable: boolean;
  /** Project ids the owner removed from the Workspace, listed under the filter menu with Restore. */ removed?: string[]; onRestore?: (id: string) => void;
  onFilters: (f: Filters) => void; onSort: (s: SortMode) => void; onOpenItem: (a: AttentionItem) => void;
  /** Opens the Workspace board in browse mode (absent: no entry). */ onBoard?: () => void;
  /** Removes finished worktrees (absent: no entry); `cleaning` while it runs. */ onClean?: () => void; cleaning?: boolean;
  onCollapse?: () => void; onNewGroup: () => void; onFolder?: (kind: FolderDialogKind) => void; onNavigate: () => void;
}

export function ProjectsHeader(p: HeaderProps) {
  const n = filterCount(p.filters);
  const on = n ? `${plural(n, "filter")} on` : "";
  const label = on ? `More: ${on}` : "More";
  const folder = (kind: FolderDialogKind) => () => { p.onNavigate(); p.onFolder!(kind); };
  return (
    <div className="relative flex h-11 flex-none items-center gap-0.5 px-2 max-lg:h-14 max-lg:pr-14">
      {p.onCollapse && (
        <Tooltip side="bottom" content={<span className="flex items-center gap-2">Collapse projects<kbd className="font-sans text-muted-foreground">⌘⇧\</kbd></span>}>
          <button type="button" onClick={p.onCollapse} aria-label="Collapse projects" aria-keyshortcuts="Meta+Shift+\" className={ICON_BTN}><ChevronsLeft aria-hidden className="size-4" /></button>
        </Tooltip>
      )}
      <h2 className="sr-only">Projects</h2><span aria-hidden className="flex-1" />
      <NextChatButton onNavigate={p.onNavigate} />
      <Inbox items={p.attention} onOpen={p.onOpenItem} />
      <span className="relative inline-flex flex-none">
        <Popover align="end" label="More" trigger={(t) => (
          <Tooltip side="bottom" content={label} suppressed={t["aria-expanded"]}>
            <button type="button" id={MORE_ID} aria-haspopup="menu" aria-label={label} {...t} className={cn(ICON_BTN, "relative")}>
              <Ellipsis aria-hidden className="size-4" />
              {n > 0 && <span aria-hidden className={cn(BADGE, "bg-primary text-primary-foreground")}>{n}</span>}
            </button>
          </Tooltip>
        )}>
          <div role="menu" aria-label="More" className="w-72 max-w-full py-1">
            <MoreEntry id="filter" icon={ListFilter} name="Filter and sort" state={[SORTS.find((s) => s.id === p.sort)!.label, on].filter(Boolean).join(", ")} popup="dialog" onSelect={() => document.getElementById(FILTER_ID)?.click()} />
            {p.onFolder && (hasNativeBridge()
              ? <OpenFolderButton onDone={p.onNavigate} role="menuitem" className={MENU_ITEM}><FolderOpen aria-hidden className="size-4 flex-none text-muted-foreground" />Open folder…</OpenFolderButton>
              : <MoreEntry id="open" icon={FolderOpen} name="Open folder…" kbd="⌘O" popup="dialog" onSelect={folder("open")} />)}
            {p.onFolder && <MoreEntry id="new-project" icon={FolderPlus} name="New project…" popup="dialog" onSelect={folder("new")} />}
            {p.editable && <MoreEntry id="new-group" icon={Tags} name="New group" onSelect={p.onNewGroup} />}
            {p.onBoard && <MoreEntry id="workspace-board" icon={LayoutGrid} name="Workspace board" popup="dialog" onSelect={p.onBoard} />}
            {p.onClean && <MoreEntry id="clean" icon={Brush} name="Remove finished worktrees…" popup="dialog" state={p.cleaning ? "running" : undefined} onSelect={p.onClean} />}
          </div>
        </Popover>
        <FilterMenu filters={p.filters} sort={p.sort} groups={p.groups} removed={p.removed ?? []} editable={p.editable} onFilters={p.onFilters} onSort={p.onSort} onRestore={p.onRestore ?? (() => undefined)} />
      </span>
    </div>
  );
}
