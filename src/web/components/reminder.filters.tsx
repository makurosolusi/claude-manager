import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { ChoiceMenu } from "@/components/choice.menu.tsx";
import { FilterChips } from "@/components/filter.chips.tsx";
import { SearchField } from "@/components/search.field.tsx";
import { Button } from "@/components/ui/button.tsx";
import { ALL_SCOPES, isFiltered, projectName, type ReminderQuery, type StatusView, type Who } from "@/lib/reminders.view.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { all: "All", mine: "Mine", managers: "From managers", open: "Open", done: "Done", filter: "Filter reminders", search: "Search reminders", box: "Search", author: "Author", scope: "Scope", allScopes: "All scopes", global: "Global", status: "Status", clear: "Clear" },
  { all: "Semua", mine: "Milik saya", managers: "Dari manager", open: "Terbuka", done: "Selesai", filter: "Saring pengingat", search: "Cari pengingat", box: "Cari", author: "Penulis", scope: "Cakupan", allScopes: "Semua cakupan", global: "Global", status: "Status", clear: "Kosongkan" },
);
const who = (): { value: Who; label: string }[] => [{ value: "all", label: SAY().all }, { value: "mine", label: SAY().mine }, { value: "managers", label: SAY().managers }];

/** Search, author, scope and status; every change goes to the URL through `onChange`. The search writes as you type. */
export function ReminderFilters({ query, projects, counts, onChange }: { query: ReminderQuery; projects: string[]; counts?: Partial<Record<StatusView, number>>; onChange: (q: ReminderQuery) => void }) {
  const [q, setQ] = useState(query.q);
  useEffect(() => setQ(query.q), [query.q]);
  const put = (patch: Partial<ReminderQuery>) => onChange({ ...query, ...patch });
  const t = SAY();
  const picked = query.scope !== ALL_SCOPES && query.scope !== "global" && !projects.includes(query.scope) ? [query.scope] : [];
  const scopes = [
    { value: ALL_SCOPES, label: t.allScopes },
    { value: "global", label: t.global },
    ...[...projects, ...picked].map((p) => ({ value: p, label: projectName(p) })),
  ];
  return (
    <div role="search" aria-label={t.filter} className="flex flex-wrap items-center gap-2">
      <SearchField value={q} label={t.search} placeholder={t.box} onChange={(v) => { setQ(v); put({ q: v }); }} className="flex-1 basis-48" />
      <FilterChips label={t.author} value={query.who} allValue="all" options={who()} onChange={(who) => put({ who })} />
      <ChoiceMenu label={t.scope} value={query.scope} options={scopes} onChange={(scope) => put({ scope })} className="max-w-48" />
      <FilterChips label={t.status} value={query.status} onChange={(status) => put({ status })}
        options={[{ value: "open", label: t.open, count: counts?.open }, { value: "done", label: t.done, count: counts?.done }]} />
      {isFiltered(query) && <Button size="sm" variant="ghost" className="max-sm:min-h-11" onClick={() => onChange({ q: "", who: "all", scope: ALL_SCOPES, status: query.status })}><X aria-hidden />{t.clear}</Button>}
    </div>
  );
}
