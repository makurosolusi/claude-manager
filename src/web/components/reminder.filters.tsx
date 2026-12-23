import { useEffect, useState } from "react";
import { Search, X } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { ALL_SCOPES, isFiltered, projectName, type ReminderQuery, type StatusView, type Who } from "@/lib/reminders.view.ts";
import { SELECTED_FILL } from "@/lib/selected.style.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { all: "All", mine: "Mine", managers: "From managers", open: "Open", done: "Done", filter: "Filter reminders", search: "Search reminders", box: "Search", author: "Author", scope: "Scope", allScopes: "All scopes", global: "Global", status: "Status", clear: "Clear" },
  { all: "Semua", mine: "Milik saya", managers: "Dari manager", open: "Terbuka", done: "Selesai", filter: "Saring pengingat", search: "Cari pengingat", box: "Cari", author: "Penulis", scope: "Cakupan", allScopes: "Semua cakupan", global: "Global", status: "Status", clear: "Kosongkan" },
);
const who = (): { id: Who; label: string }[] => [{ id: "all", label: SAY().all }, { id: "mine", label: SAY().mine }, { id: "managers", label: SAY().managers }];
const statuses = (): { id: StatusView; label: string }[] => [{ id: "open", label: SAY().open }, { id: "done", label: SAY().done }];
const CONTROL = "min-h-11 rounded-md border border-input bg-transparent text-base outline-hidden focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-9 sm:text-sm dark:bg-input/30";

/** Segmented single choice (radio semantics) with counts. */
function Segmented<T extends string>({ label, value, options, counts, onChange }: { label: string; value: T; options: { id: T; label: string }[]; counts?: Partial<Record<T, number>>; onChange: (v: T) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-md border bg-muted/40 p-0.5">
      {options.map((o) => (
        <button key={o.id} type="button" role="radio" aria-checked={value === o.id} onClick={() => onChange(o.id)}
          className={cn("inline-flex min-h-11 min-w-11 justify-center items-center gap-1.5 rounded-[5px] px-3 text-sm font-medium text-muted-foreground outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-8",
            value === o.id ? SELECTED_FILL : "hover:text-foreground")}>
          {o.label}{counts?.[o.id] !== undefined && <span className="text-xs tabular-nums opacity-70">{counts[o.id]}</span>}
        </button>
      ))}
    </div>
  );
}

/** Search, author, scope and status; every change goes to the URL through `onChange`. The search writes as you type. */
export function ReminderFilters({ query, projects, counts, onChange }: { query: ReminderQuery; projects: string[]; counts?: Partial<Record<StatusView, number>>; onChange: (q: ReminderQuery) => void }) {
  const [q, setQ] = useState(query.q);
  useEffect(() => setQ(query.q), [query.q]);
  const put = (patch: Partial<ReminderQuery>) => onChange({ ...query, ...patch });
  const t = SAY();
  return (
    <div role="search" aria-label={t.filter} className="flex flex-wrap items-center gap-2">
      <label className="relative min-w-0 flex-1 basis-48">
        <span className="sr-only">{t.search}</span>
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <input type="search" value={q} placeholder={t.box} onChange={(e) => { setQ(e.target.value); put({ q: e.target.value }); }} className={cn(CONTROL, "w-full pr-2 pl-8")} />
      </label>
      <Segmented label={t.author} value={query.who} options={who()} onChange={(who) => put({ who })} />
      <label className="flex items-center">
        <span className="sr-only">{t.scope}</span>
        <select value={query.scope} onChange={(e) => put({ scope: e.target.value })} className={cn(CONTROL, "max-w-48 px-2")}>
          <option value={ALL_SCOPES}>{t.allScopes}</option>
          <option value="global">{t.global}</option>
          {projects.map((p) => <option key={p} value={p}>{projectName(p)}</option>)}
          {query.scope !== ALL_SCOPES && query.scope !== "global" && !projects.includes(query.scope) && <option value={query.scope}>{projectName(query.scope)}</option>}
        </select>
      </label>
      <Segmented label={t.status} value={query.status} options={statuses()} counts={counts} onChange={(status) => put({ status })} />
      {isFiltered(query) && <Button size="sm" variant="ghost" className="max-sm:min-h-11" onClick={() => onChange({ q: "", who: "all", scope: ALL_SCOPES, status: query.status })}><X aria-hidden />{t.clear}</Button>}
    </div>
  );
}
