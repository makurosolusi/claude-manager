import { useEffect, useState } from "react";
import { History } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { HistoryDetail } from "@/components/browser.history.detail.tsx";
import { HistoryList, type Listed } from "@/components/browser.history.list.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { useApi, type Query } from "@/lib/api.client.ts";
import { cn } from "@/lib/cn.ts";

const HISTORY = "/api/browser/history";
/** Sessions per page of the list. */
export const HISTORY_PAGE = 20;
const DAY_MS = 24 * 3_600_000;

export interface HistoryFilters { agent: string; profile: string; from: string; to: string }
export const NO_FILTERS: HistoryFilters = { agent: "", profile: "", from: "", to: "" };

/** The list query for the filters and page: day boxes (`YYYY-MM-DD`, local) become the start of the first day and the end of the last. */
export function historyQuery(f: HistoryFilters, page: number): Query {
  const day = (v: string) => (v ? new Date(`${v}T00:00:00`).getTime() : undefined);
  const to = day(f.to);
  return { agent: f.agent.trim(), profile: f.profile.trim(), from: day(f.from), to: to === undefined ? undefined : to + DAY_MS - 1, limit: HISTORY_PAGE, offset: page * HISTORY_PAGE };
}

/** The agents and profiles seen so far, sorted: what the two filter boxes suggest. */
export const knownValues = (seen: readonly string[], more: readonly string[]): string[] => [...new Set([...seen, ...more])].sort();

interface FiltersProps { value: HistoryFilters; onChange: (f: HistoryFilters) => void; agents: readonly string[]; profiles: readonly string[]; liveOnly: boolean; onLive: (v: boolean) => void }

function Filters({ value, onChange, agents, profiles, liveOnly, onLive }: FiltersProps) {
  const field = (key: keyof HistoryFilters, label: string, type = "text", options?: readonly string[]) => (
    <label className="flex min-w-32 flex-1 flex-col gap-1 text-xs text-muted-foreground">{label}
      <Input type={type} value={value[key]} list={options ? `history-${key}` : undefined} onChange={(e) => onChange({ ...value, [key]: e.target.value })} />
      {options && <datalist id={`history-${key}`}>{options.map((o) => <option key={o} value={o} />)}</datalist>}
    </label>
  );
  return (
    <div role="search" aria-label="Filter history" className="flex flex-wrap items-end gap-3">
      {field("agent", "Agent", "text", agents)}{field("profile", "Profile", "text", profiles)}{field("from", "From", "date")}{field("to", "To", "date")}
      <label className="flex h-9 items-center gap-2 text-sm max-sm:min-h-11"><input type="checkbox" checked={liveOnly} onChange={(e) => onLive(e.target.checked)} className="size-4 focus-ring" />Open now</label>
    </div>
  );
}

/** The Browser page's History tab: every session an agent used, closed ones too, with filters, a page at a time and each one's steps. Below `lg` a picked session replaces the list. */
export function BrowserHistory() {
  const [filters, setFilters] = useState(NO_FILTERS);
  const [page, setPage] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const [liveOnly, setLiveOnly] = useState(false);
  const [agents, setAgents] = useState<string[]>([]);
  const [profiles, setProfiles] = useState<string[]>([]);
  const { data, error, loading } = useApi<{ sessions: Listed[]; total: number }>(HISTORY, historyQuery(filters, page));
  useEffect(() => {
    if (!data) return;
    setAgents((a) => knownValues(a, data.sessions.map((s) => s.agent)));
    setProfiles((p) => knownValues(p, data.sessions.map((s) => s.profile)));
  }, [data]);
  const change = (f: HistoryFilters) => { setFilters(f); setPage(0); };
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / HISTORY_PAGE));
  const shown = (data?.sessions ?? []).filter((s) => !liveOnly || s.live);
  const open = shown.find((s) => s.id === openId) ?? null;
  return (
    <div className="flex flex-col gap-3">
      <div className={cn(open && "max-lg:hidden")}><Filters value={filters} onChange={change} agents={agents} profiles={profiles} liveOnly={liveOnly} onLive={setLiveOnly} /></div>
      {error && !data ? <p role="alert" className="text-sm text-tone-danger-fg">Couldn't load the history. {error.message}</p>
        : loading || !data ? <Skeleton label="Loading the history" />
        : data.sessions.length === 0 ? <EmptyState icon={History} title="No browser history" line="Sessions an agent used show here after they close, with what it did and a picture of each page." size="compact" />
        : (
          <div className="grid gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
            <div className={cn("flex flex-col gap-2", open && "max-lg:hidden")}>
              {shown.length === 0 ? <p className="text-sm text-muted-foreground">No session on this page is open now.</p> : <HistoryList sessions={shown} openId={openId} onOpen={setOpenId} />}
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)}>Newer</Button>
                <span>Page {page + 1} of {pages}</span>
                <Button size="sm" variant="outline" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Older</Button>
              </div>
            </div>
            {open ? <HistoryDetail session={open} onBack={() => setOpenId(null)} /> : <p className="text-sm text-muted-foreground max-lg:hidden">Pick a session to see its steps.</p>}
          </div>
        )}
    </div>
  );
}
