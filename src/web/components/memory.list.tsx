import { FolderX, GitBranch, Globe } from "lucide-react";
import type { BrainListRow } from "../../brain/brain.types.ts";
import { ChoiceMenu } from "@/components/choice.menu.tsx";
import { PaginatedList } from "@/components/paginated.list.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { SearchField } from "@/components/search.field.tsx";
import { Switch } from "@/components/ui/switch.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import { breakdown, GLOBAL_KEY, memoryHref, notesOf, rowName, sortLabel, SORTS, worktreeNotes, type MemorySort } from "@/lib/memory.model.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    search: "Search projects and notes", sort: "Sort", hideEmpty: "Hide empty and archived", hidden: (n: number) => `${n} hidden (empty or folder missing) ·`, show: "Show",
    projects: "Projects", noun: "projects", global: "Notes every project starts with", notes: (n: number) => plural(n, "note"), missing: "Folder missing",
    fromHelpers: (n: number) => `${plural(n, "note")} from helper worktrees`,
  },
  {
    search: "Cari proyek dan catatan", sort: "Urutkan", hideEmpty: "Sembunyikan yang kosong dan diarsipkan", hidden: (n) => `${n} disembunyikan (kosong atau folder tidak ada) ·`, show: "Tampilkan",
    projects: "Proyek", noun: "proyek", global: "Catatan yang dipakai semua proyek sejak awal", notes: (n) => `${fmtInt(n)} catatan`, missing: "Folder tidak ada",
    fromHelpers: (n) => `${fmtInt(n)} catatan dari worktree helper`,
  },
);

const ROW = "flex min-h-11 min-w-0 flex-col gap-0.5 rounded-md px-2.5 py-2 outline-hidden focus-visible:ring-2 focus-visible:ring-ring";
/** Projects shown before Show more. */
const PROJECT_PAGE = 50;
export const SEARCH_ID = "memory-search";

export interface ListControls {
  q: string;
  setQ: (q: string) => void;
  sort: MemorySort;
  setSort: (s: MemorySort) => void;
  hideEmpty: boolean;
  setHideEmpty: (v: boolean) => void;
}

/** Search field, sort and the hide toggle over the project list. */
export function MemoryListControls({ c, hidden }: { c: ListControls; hidden: number }) {
  const t = SAY();
  return (
    <div className="flex flex-col gap-2">
      {/* Esc also leaves the field, so ↑↓ move between projects again. */}
      <div role="search" onKeyDownCapture={(e) => { if (e.key === "Escape") (e.target as HTMLElement).blur(); }}>
        <SearchField id={SEARCH_ID} shortcut label={t.search} value={c.q} onChange={c.setQ} />
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <ChoiceMenu label={t.sort} showLabel value={c.sort} onChange={c.setSort} options={SORTS.map((s) => ({ value: s, label: sortLabel(s) }))} />
        <Switch checked={c.hideEmpty} onCheckedChange={c.setHideEmpty} label={t.hideEmpty} showLabel className="ml-auto" />
      </div>
      {c.hideEmpty && hidden > 0 && (
        <p role="status" className="flex items-center gap-1 px-1 text-xs text-muted-foreground">
          {t.hidden(hidden)}
          <button type="button" onClick={() => c.setHideEmpty(false)} className="min-h-11 rounded-sm px-1 font-medium text-foreground underline-offset-2 outline-hidden hover:underline focus-visible:ring-2 focus-visible:ring-ring md:min-h-0">{t.show}</button>
        </p>
      )}
    </div>
  );
}

interface ListProps {
  rows: readonly BrainListRow[];
  selected: string | null;
  globalCount: number | undefined;
}

/** Global pinned on top, then one row per project: name, note count, last change, section breakdown, worktree notes. */
export function MemoryProjectList({ rows, selected, globalCount }: ListProps) {
  const on = (key: string) => selected === key;
  const t = SAY();
  return (
    <nav aria-label={t.projects}>
      <ul className="flex flex-col gap-0.5">
        <li>
          <a href={memoryHref(GLOBAL_KEY)} aria-current={on(GLOBAL_KEY) ? "page" : undefined} data-memory-key={GLOBAL_KEY}
            className={cn(ROW, on(GLOBAL_KEY) ? "bg-surface-hover" : "hover:bg-surface-hover/60")}>
            <span className="flex items-center gap-2">
              <Globe aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="flex-1 text-sm font-medium">Global</span>
              {globalCount !== undefined && <span className="text-xs text-muted-foreground tabular-nums">{t.notes(globalCount)}</span>}
            </span>
            <span className="pl-6 text-xs text-muted-foreground">{t.global}</span>
          </a>
        </li>
        <li aria-hidden className="mx-2.5 my-1 border-t" />
        <PaginatedList items={rows} pageSize={PROJECT_PAGE} noun={t.noun} inList render={(r) => {
          const wt = worktreeNotes(r);
          const parts = breakdown(r);
          return (
            <li key={r.key}>
              <a href={memoryHref(r.key)} aria-current={on(r.key) ? "page" : undefined} data-memory-key={r.key}
                className={cn(ROW, on(r.key) ? "bg-surface-hover" : "hover:bg-surface-hover/60")}>
                <span className="truncate text-sm font-medium" title={r.path}>{rowName(r)}</span>
                <span className="text-xs text-muted-foreground tabular-nums">{t.notes(notesOf(r))} · <RelativeTime iso={r.updatedAt} /></span>
                {r.missing && <span className="flex items-center gap-1 text-xs text-tone-warning-fg"><FolderX aria-hidden className="size-3" />{t.missing}</span>}
                {parts && <span className="truncate text-xs text-muted-foreground">{parts}</span>}
                {wt > 0 && <span className="flex items-center gap-1 text-xs text-muted-foreground"><GitBranch aria-hidden className="size-3" />{t.fromHelpers(wt)}</span>}
              </a>
            </li>
          );
        }} />
      </ul>
    </nav>
  );
}
