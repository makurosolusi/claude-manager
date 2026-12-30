import { Archive, Brush, ChevronsLeft, ClockArrowDown, Ellipsis, FolderOpen, FolderPlus, LayoutGrid, ListFilter, Tags, type LucideIcon } from "lucide-react";
import { NextChatButton } from "@/components/chat.next.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Select } from "@/components/ui/select.tsx";
import { closeMenu, ICON_BTN, MENU_ITEM } from "@/components/workspace.header.tsx";
import { MoreEntry } from "@/components/workspace.header.more.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ActMark } from "@/components/act.mark.tsx";
import { ProjectName } from "@/components/name.mark.tsx";
import { OpenFolderButton } from "@/components/workspace.open.folder.tsx";
import type { FolderDialogKind } from "@/components/workspace.folder.dialogs.tsx";
import { NeedsBadge } from "@/components/needs.badge.tsx";
import { NeedsPeek } from "@/components/needs.peek.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { useNeeds } from "@/lib/needs.store.ts";
import { cn } from "@/lib/cn.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { NEEDS_ICON } from "@/lib/icon.map.ts";
import { hasNativeBridge } from "@/lib/native.bridge.ts";
import { filterCount, NO_FILTERS, type AttentionItem, type Filters, type SortMode, type StatusFilter } from "@/lib/workspace.sidebar.model.ts";
import type { SidebarGroup } from "@/lib/workspace.sidebar.ops.ts";
import { STATE_SAY } from "@/lib/workspace.sidebar.words.ts";
import { KeyHint } from "@/components/ui/key.hint.tsx";
import { ariaKeys, useKeyLabel, type ActionId } from "@/lib/shortcuts.keys.ts";

const SAY = words(
  {
    working: "Working", idle: "Idle", myOrder: "My order", newest: "Newest first", byName: "Name",
    attention: "Needs your attention", bell: (count: number, finished: number) => `Needs you: ${count || "nothing"}${finished ? `, ${plural(finished, "finished chat")}` : ""}`,
    lead: "Needs you, then finished while you were away", list: "Attention", finished: "Finished", clear: "Nothing needs you right now.", notKnown: "What waits for you is not known right now.", seeAll: (count: number) => `See all ${count} that need you`,
    filterSort: "Filter and sort projects", order: "Order of projects and chats", status: "Status", group: "Group", allGroups: "All groups", ungrouped: "Ungrouped",
    hideIdle: "Hide idle projects", showAll: "Show all", idleOver: (d: number) => `Idle over ${d} days`, removed: "Removed projects", restoreOne: (folder: string) => `Restore ${folder}`, restore: "Restore", clear_: "Clear filters",
    filtersOn: (n: number) => `${plural(n, "filter")} on`, more: "More", moreWith: (on: string) => `More: ${on}`, collapse: "Collapse projects", filter: "Filter and sort",
    openFolder: "Open folder…", newProject: "New project…", newGroup: "New group", board: "Workspace board", clean: "Remove finished worktrees…", running: "running", tools: "Project tools", archived: "Archived chats", older: "Archive older chats…",
  },
  {
    working: "Bekerja", idle: "Diam", myOrder: "Urutan saya", newest: "Terbaru dulu", byName: "Nama",
    attention: "Menunggu Anda", bell: (count, finished) => `Menunggu Anda: ${count ? fmtInt(count) : "tidak ada"}${finished ? `, ${fmtInt(finished)} chat selesai` : ""}`,
    lead: "Menunggu Anda, lalu yang selesai selagi Anda pergi", list: "List tunggu", finished: "Selesai", clear: "Belum ada yang menunggu Anda.", notKnown: "Yang menunggu Anda belum bisa diperiksa sekarang.", seeAll: (count) => `Lihat semua ${fmtInt(count)} yang menunggu Anda`,
    filterSort: "Saring dan urutkan proyek", order: "Urutan proyek dan chat", status: "Status", group: "Grup", allGroups: "Semua grup", ungrouped: "Tanpa grup",
    hideIdle: "Sembunyikan proyek diam", showAll: "Tampilkan semua", idleOver: (d) => `Diam lebih dari ${d} hari`, removed: "Proyek yang dikeluarkan", restoreOne: (folder) => `Pulihkan ${folder}`, restore: "Pulihkan", clear_: "Bersihkan filter",
    filtersOn: (n) => `${fmtInt(n)} filter aktif`, more: "Lainnya", moreWith: (on) => `Lainnya: ${on}`, collapse: "Ciutkan proyek", filter: "Saring dan urutkan",
    openFolder: "Buka folder…", newProject: "Proyek baru…", newGroup: "Grup baru", board: "Workspace board", clean: "Hapus worktree yang sudah selesai…", running: "berjalan", tools: "Tool proyek", archived: "Chat arsip", older: "Archive chat lama…",
  },
);

// The top row of the column: collapse, an icon each for filter and sort, Open folder…, New project…, New group and the Workspace board, "Needs you" with
// the one number of what waits on him, and More, which names them all with their state (a phone has only that) and has the worktree clean-up.

const BADGE = "absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold leading-none";
const statuses = (): { id: StatusFilter; label: string }[] => [{ id: "working", label: SAY().working }, { id: "needs", label: STATE_SAY().waiting }, { id: "failed", label: STATE_SAY().failed }, { id: "idle", label: SAY().idle }];
const sorts = (): { id: SortMode; label: string }[] => [{ id: "manual", label: SAY().myOrder }, { id: "newest", label: SAY().newest }, { id: "name", label: SAY().byName }];
const IDLE_DAYS = [3, 7, 30];
const CHECK_ROW = "flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-sm px-2 text-sm hover:bg-surface-hover sm:min-h-8";
const NEEDS_HREF = hashHref("/managers/needs-you");
export const SIDEBAR_MORE_ID = "workspace-sidebar-more";
const MORE_ID = SIDEBAR_MORE_ID;
const FILTER_ID = "workspace-sidebar-filter";
const FILTER_BUTTON_ID = "workspace-sidebar-filter-button";

/** The "Needs you" button: what its number counts by name (the one "Needs you" list), then the chats that finished while he was away. */
function Inbox({ items, onOpen, onLeave }: { items: AttentionItem[]; onOpen: (a: AttentionItem) => void; onLeave: () => void }) {
  const { count, allClear } = useNeeds();
  const finished = items.filter((a) => a.kind !== "needs");
  useKeyLabel("nextNeeds"); // draws the bell again when the key changes
  const t = SAY();
  return (
    <Popover label={t.attention} align="end" trigger={(p) => (
      <button type="button" {...p} aria-label={t.bell(count, finished.length)}aria-keyshortcuts={ariaKeys("nextNeeds")} className={cn(ICON_BTN, "relative")}>
        <NEEDS_ICON aria-hidden className="size-4" />
        <NeedsBadge className="absolute -top-0.5 -right-0.5" />
      </button>
    )}>
      <div className="w-80 max-w-full py-1">
        <p className="px-3 py-1.5 text-xs font-medium text-muted-foreground">{t.lead}</p>
        <div role="menu" aria-label={t.list} className="max-h-80 overflow-y-auto">
          <NeedsPeek onLeave={onLeave} />
          {finished.map((a) => (
            <button key={a.chat} type="button" role="menuitem" onClick={(e) => closeMenu(e, () => onOpen(a))} className={cn(MENU_ITEM, "gap-2.5")}>
              <ActMark act="done" still />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium">{a.title}</span>
                <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground"><ProjectName name={a.project} /><span className="flex-none">· {t.finished}</span></span>
              </span>
              {a.at && <span className="flex-none text-xs text-muted-foreground"><RelativeTime iso={a.at} /></span>}
            </button>
          ))}
          {!count && !finished.length && <p className="px-3 py-3 text-sm text-muted-foreground">{allClear ? t.clear : t.notKnown}</p>}
        </div>
        {count > 0 && <a href={NEEDS_HREF} className="flex min-h-8 items-center px-3 text-xs text-primary hover:underline focus-ring max-sm:min-h-11">{t.seeAll(count)}</a>}
      </div>
    </Popover>
  );
}

/** The last folder name of a project id (real or masked path), for a removed project that no longer has a row. */
const folderOf = (id: string) => id.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || id;

interface FilterProps { filters: Filters; sort: SortMode; groups: SidebarGroup[]; removed: string[]; editable: boolean; onFilters: (f: Filters) => void; onSort: (s: SortMode) => void; onRestore: (id: string) => void }

/** Filter and sort, opened from its icon or from More: its own trigger is an invisible spot under More and hands the focus to the icon, on a phone to More. */
function FilterMenu({ filters, sort, groups, removed, editable, onFilters, onSort, onRestore }: FilterProps) {
  const toggle = (s: StatusFilter) => onFilters({ ...filters, status: filters.status.includes(s) ? filters.status.filter((x) => x !== s) : [...filters.status, s] });
  const t = SAY();
  return (
    <Popover label={t.filterSort} align="end" trigger={(p) => (
      <button type="button" id={FILTER_ID} tabIndex={-1} aria-hidden="true" onFocus={() => { const button = document.getElementById(FILTER_BUTTON_ID); (button?.offsetParent ? button : document.getElementById(MORE_ID))?.focus(); }} {...p} className="pointer-events-none absolute right-0 bottom-0 size-0 overflow-hidden" />
    )}>
      <div className="flex w-60 flex-col gap-2 p-2 text-sm">
        <fieldset><legend className="px-2 pb-1 text-xs font-medium text-muted-foreground">{t.order}</legend>
          {sorts().map((s) => <label key={s.id} className={CHECK_ROW}><input type="radio" name="cm-sidebar-sort" checked={sort === s.id} onChange={() => onSort(s.id)} />{s.label}</label>)}
        </fieldset>
        <fieldset><legend className="px-2 pb-1 text-xs font-medium text-muted-foreground">{t.status}</legend>
          {statuses().map((s) => <label key={s.id} className={CHECK_ROW}><input type="checkbox" checked={filters.status.includes(s.id)} onChange={() => toggle(s.id)} />{s.label}</label>)}
        </fieldset>
        {groups.length > 0 && (
          <label className="flex flex-col gap-1 px-2"><span className="text-xs font-medium text-muted-foreground">{t.group}</span>
            <Select label={t.group} value={filters.group ?? "*"} onChange={(e) => onFilters({ ...filters, group: e.target.value === "*" ? null : e.target.value })}>
              <option value="*">{t.allGroups}</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}<option value="">{t.ungrouped}</option>
            </Select>
          </label>
        )}
        <label className="flex flex-col gap-1 px-2"><span className="text-xs font-medium text-muted-foreground">{t.hideIdle}</span>
          <Select label={t.hideIdle} value={filters.idleDays ?? 0} onChange={(e) => onFilters({ ...filters, idleDays: Number(e.target.value) || null })}>
            <option value={0}>{t.showAll}</option>{IDLE_DAYS.map((d) => <option key={d} value={d}>{t.idleOver(d)}</option>)}
          </Select>
        </label>
        {removed.length > 0 && (
          <fieldset><legend className="px-2 pb-1 text-xs font-medium text-muted-foreground">{t.removed}</legend>
            {removed.map((id) => (
              <div key={id} className="flex min-h-11 items-center gap-2 px-2 text-sm sm:min-h-8">
                <ProjectName name={folderOf(id)} title={id} className="flex-1" />
                {editable && <button type="button" aria-label={t.restoreOne(folderOf(id))} onClick={() => onRestore(id)} className="rounded px-1.5 py-0.5 font-medium text-primary hover:bg-accent">{t.restore}</button>}
              </div>
            ))}
          </fieldset>
        )}
        {filterCount(filters) > 0 && <button type="button" onClick={() => onFilters(NO_FILTERS)} className="h-8 rounded-md border text-sm hover:bg-accent max-sm:h-11">{t.clear_}</button>}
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
  /** Shows the archived chats of the project in view (absent: no entry). */ onArchived?: () => void;
  /** Asks to archive older chats (absent: no entry); `olderOff` without a project. */ onOlder?: () => void; olderOff?: boolean;
}

const openFilter = () => document.getElementById(FILTER_ID)?.click();

/** One icon of the row above the column; its entry in More does the same. */
function Tool({ id, icon: Icon, name, keyId, pressed, popup, onClick }: { id?: string; icon: LucideIcon; name: string; keyId?: ActionId; pressed?: boolean; popup?: boolean; onClick: () => void }) {
  useKeyLabel(keyId); // draws the button again when the key changes
  return (
    <Tooltip side="bottom" content={<span className="flex items-center gap-2">{name}<KeyHint id={keyId} /></span>}>
      <button type="button" id={id} aria-label={name} aria-keyshortcuts={keyId && ariaKeys(keyId)} aria-haspopup={popup ? "dialog" : undefined} onClick={onClick} className={cn(ICON_BTN, pressed && "bg-tone-info-bg text-tone-info-fg")}><Icon aria-hidden className="size-4" /></button>
    </Tooltip>
  );
}

/** "Archived chats" and "Archive older chats…", as entries of a "…" menu. */
export function ChatsEntries({ onArchived, onOlder, olderOff }: Pick<HeaderProps, "onArchived" | "onOlder" | "olderOff">) {
  const t = SAY();
  return (
    <>
      {onArchived && <MoreEntry id="archived" icon={Archive} name={t.archived} onSelect={onArchived} />}
      {onOlder && <MoreEntry id="archive-older" icon={ClockArrowDown} name={t.older} popup="dialog" disabled={olderOff} onSelect={onOlder} />}
    </>
  );
}

export function ProjectsHeader(p: HeaderProps) {
  const n = filterCount(p.filters);
  useKeyLabel("collapse");
  const t = SAY();
  const on = n ? t.filtersOn(n) : "";
  const label = on ? t.moreWith(on) : t.more;
  const folder = (kind: FolderDialogKind) => () => { p.onNavigate(); p.onFolder!(kind); };
  return (
    // A narrow column puts the second half on a line of its own.
    <div className="relative flex min-h-11 flex-none flex-wrap items-center px-2 py-1 max-lg:min-h-14 max-lg:pr-14">
      {p.onCollapse && (
        <Tooltip side="bottom" content={<span className="flex items-center gap-2">{t.collapse}<KeyHint id="collapse" /></span>}>
          <button type="button" onClick={p.onCollapse} aria-label={t.collapse} aria-keyshortcuts={ariaKeys("collapse")} className={ICON_BTN}><ChevronsLeft aria-hidden className="size-4" /></button>
        </Tooltip>
      )}
      {/* On a phone these are entries of More only: there is no room for five touch targets. */}
      <div role="toolbar" aria-label={t.tools} className="flex items-center max-sm:hidden">
        <Tool id={FILTER_BUTTON_ID} icon={ListFilter} name={[t.filter, on].filter(Boolean).join(": ")} pressed={n > 0} popup onClick={openFilter} />
        {p.onFolder && (hasNativeBridge()
          ? <OpenFolderButton onDone={p.onNavigate} className={ICON_BTN}><FolderOpen aria-hidden className="size-4" /><span className="sr-only">{t.openFolder}</span></OpenFolderButton>
          : <Tool icon={FolderOpen} name={t.openFolder} keyId="openFolder" popup onClick={folder("open")} />)}
        {p.onFolder && <Tool icon={FolderPlus} name={t.newProject} popup onClick={folder("new")} />}
        {p.editable && <Tool icon={Tags} name={t.newGroup} onClick={p.onNewGroup} />}
        {p.onBoard && <Tool icon={LayoutGrid} name={t.board} popup onClick={p.onBoard} />}
      </div>
      <div className="ml-auto flex items-center">
      <NextChatButton onNavigate={p.onNavigate} />
      <Inbox items={p.attention} onOpen={p.onOpenItem} onLeave={p.onNavigate} />
      <span className="relative inline-flex flex-none">
        <Popover align="end" label={t.more} trigger={(tr) => (
          <Tooltip side="bottom" content={label} suppressed={tr["aria-expanded"]}>
            <button type="button" id={MORE_ID} aria-haspopup="menu" aria-label={label} {...tr} className={cn(ICON_BTN, "relative")}>
              <Ellipsis aria-hidden className="size-4" />
              {n > 0 && <span aria-hidden className={cn(BADGE, "bg-primary text-primary-foreground")}>{n}</span>}
            </button>
          </Tooltip>
        )}>
          <div role="menu" aria-label={t.more} className="w-72 max-w-full py-1">
            <MoreEntry id="filter" icon={ListFilter} name={t.filter} state={[sorts().find((s) => s.id === p.sort)!.label, on].filter(Boolean).join(", ")} popup="dialog" onSelect={openFilter} />
            {p.onFolder && (hasNativeBridge()
              ? <OpenFolderButton onDone={p.onNavigate} role="menuitem" className={MENU_ITEM}><FolderOpen aria-hidden className="size-4 flex-none text-muted-foreground" />{t.openFolder}</OpenFolderButton>
              : <MoreEntry id="open" icon={FolderOpen} name={t.openFolder} keyId="openFolder" popup="dialog" onSelect={folder("open")} />)}
            {p.onFolder && <MoreEntry id="new-project" icon={FolderPlus} name={t.newProject} popup="dialog" onSelect={folder("new")} />}
            {p.editable && <MoreEntry id="new-group" icon={Tags} name={t.newGroup} onSelect={p.onNewGroup} />}
            {p.onBoard && <MoreEntry id="workspace-board" icon={LayoutGrid} name={t.board} popup="dialog" onSelect={p.onBoard} />}
            {p.onClean && <MoreEntry id="clean" icon={Brush} name={t.clean} popup="dialog" state={p.cleaning ? t.running : undefined} onSelect={p.onClean} />}
            {(p.onArchived || p.onOlder) && (
              <div role="group" className="mt-1 border-t pt-1">
                <ChatsEntries onArchived={p.onArchived} onOlder={p.onOlder} olderOff={p.olderOff} />
              </div>
            )}
          </div>
        </Popover>
        <FilterMenu filters={p.filters} sort={p.sort} groups={p.groups} removed={p.removed ?? []} editable={p.editable} onFilters={p.onFilters} onSort={p.onSort} onRestore={p.onRestore ?? (() => undefined)} />
      </span>
      </div>
    </div>
  );
}
