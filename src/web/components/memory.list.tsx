import { FolderX, GitBranch, Globe, Search, X } from "lucide-react";
import type { BrainListRow } from "../../brain/brain.types.ts";
import { PaginatedList } from "@/components/paginated.list.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { cn } from "@/lib/cn.ts";
import { plural } from "@/lib/format.ts";
import { breakdown, GLOBAL_KEY, memoryHref, notesOf, rowName, SORT_LABEL, worktreeNotes, type MemorySort } from "@/lib/memory.model.ts";

const ROW = "flex min-h-11 min-w-0 flex-col gap-0.5 rounded-md px-2.5 py-2 outline-hidden focus-visible:ring-2 focus-visible:ring-ring";
const FIELD = "h-11 rounded-md border border-input bg-transparent text-sm outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/50 md:h-8 dark:bg-input/30";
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
  return (
    <div className="flex flex-col gap-2">
      <div role="search" className="relative">
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <input id={SEARCH_ID} type="search" value={c.q} placeholder="Search projects and notes" aria-label="Search projects and notes" aria-keyshortcuts="/"
          onChange={(e) => c.setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") { c.setQ(""); e.currentTarget.blur(); } }}
          className={cn(FIELD, "w-full pr-16 pl-8 placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden")} />
        {c.q ? (
          <button type="button" aria-label="Clear search" onClick={() => c.setQ("")}
            className="absolute top-1/2 right-0 inline-flex size-11 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:size-8">
            <X aria-hidden className="size-4" />
          </button>
        ) : <kbd aria-hidden className="absolute top-1/2 right-2 -translate-y-1/2 rounded border px-1.5 font-mono text-[11px] text-muted-foreground max-md:hidden">/</kbd>}
      </div>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <label className="flex items-center gap-1.5">
          Sort
          <select value={c.sort} onChange={(e) => c.setSort(e.target.value as MemorySort)} className={cn(FIELD, "px-1.5 text-xs text-foreground md:h-7")}>
            {(Object.keys(SORT_LABEL) as MemorySort[]).map((s) => <option key={s} value={s}>{SORT_LABEL[s]}</option>)}
          </select>
        </label>
        <label className="ml-auto flex min-h-11 cursor-pointer items-center gap-1.5 md:min-h-7">
          <input type="checkbox" checked={c.hideEmpty} onChange={(e) => c.setHideEmpty(e.target.checked)} className="size-4 accent-foreground" />
          Hide empty and archived
        </label>
      </div>
      {c.hideEmpty && hidden > 0 && (
        <p role="status" className="flex items-center gap-1 px-1 text-xs text-muted-foreground">
          {hidden} hidden (empty or folder missing) ·
          <button type="button" onClick={() => c.setHideEmpty(false)} className="min-h-11 rounded-sm px-1 font-medium text-foreground underline-offset-2 outline-hidden hover:underline focus-visible:ring-2 focus-visible:ring-ring md:min-h-0">Show</button>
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
  return (
    <nav aria-label="Projects">
      <ul className="flex flex-col gap-0.5">
        <li>
          <a href={memoryHref(GLOBAL_KEY)} aria-current={on(GLOBAL_KEY) ? "page" : undefined} data-memory-key={GLOBAL_KEY}
            className={cn(ROW, on(GLOBAL_KEY) ? "bg-surface-hover" : "hover:bg-surface-hover/60")}>
            <span className="flex items-center gap-2">
              <Globe aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="flex-1 text-sm font-medium">Global</span>
              {globalCount !== undefined && <span className="text-xs text-muted-foreground tabular-nums">{plural(globalCount, "note")}</span>}
            </span>
            <span className="pl-6 text-xs text-muted-foreground">Notes every project starts with</span>
          </a>
        </li>
        <li aria-hidden className="mx-2.5 my-1 border-t" />
        <PaginatedList items={rows} pageSize={PROJECT_PAGE} noun="projects" inList render={(r) => {
          const wt = worktreeNotes(r);
          const parts = breakdown(r);
          return (
            <li key={r.key}>
              <a href={memoryHref(r.key)} aria-current={on(r.key) ? "page" : undefined} data-memory-key={r.key}
                className={cn(ROW, on(r.key) ? "bg-surface-hover" : "hover:bg-surface-hover/60")}>
                <span className="truncate text-sm font-medium" title={r.path}>{rowName(r)}</span>
                <span className="text-xs text-muted-foreground tabular-nums">{plural(notesOf(r), "note")} · <RelativeTime iso={r.updatedAt} /></span>
                {r.missing && <span className="flex items-center gap-1 text-xs text-tone-warning-fg"><FolderX aria-hidden className="size-3" />Folder missing</span>}
                {parts && <span className="truncate text-xs text-muted-foreground">{parts}</span>}
                {wt > 0 && <span className="flex items-center gap-1 text-xs text-muted-foreground"><GitBranch aria-hidden className="size-3" />{plural(wt, "note")} from worker worktrees</span>}
              </a>
            </li>
          );
        }} />
      </ul>
    </nav>
  );
}
