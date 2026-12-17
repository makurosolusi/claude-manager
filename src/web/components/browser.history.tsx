import { useState } from "react";
import { History } from "lucide-react";
import type { LedgerRow } from "../../browser/browser.ledger.ts";
import type { HistorySession } from "../../browser/browser.history.ts";
import { EmptyState } from "@/components/empty.state.tsx";
import { HistoryTimeline } from "@/components/browser.history.timeline.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { Truncate } from "@/components/ui/truncate.tsx";
import { useApi, type Query } from "@/lib/api.client.ts";

const HISTORY = "/api/browser/history";
/** Sessions per page of the list. */
export const HISTORY_PAGE = 20;
const DAY_MS = 24 * 3_600_000;

export interface HistoryFilters { agent: string; profile: string; from: string; to: string }
export const NO_FILTERS: HistoryFilters = { agent: "", profile: "", from: "", to: "" };
type Listed = HistorySession & { live: boolean };

/** The list query for the filters and page: day boxes (`YYYY-MM-DD`, local) become the start of the first day and the end of the last. */
export function historyQuery(f: HistoryFilters, page: number): Query {
  const day = (v: string) => (v ? new Date(`${v}T00:00:00`).getTime() : undefined);
  const to = day(f.to);
  return { agent: f.agent.trim(), profile: f.profile.trim(), from: day(f.from), to: to === undefined ? undefined : to + DAY_MS - 1, limit: HISTORY_PAGE, offset: page * HISTORY_PAGE };
}

/** "5 actions, 2 pictures". */
const counts = (s: HistorySession) => `${s.actions} ${s.actions === 1 ? "action" : "actions"}, ${s.thumbs} ${s.thumbs === 1 ? "picture" : "pictures"}`;

/** The list of sessions, one button each; the open one is marked. */
export function HistoryList({ sessions, openId, onOpen }: { sessions: readonly Listed[]; openId: string | null; onOpen: (id: string) => void }) {
  return (
    <ul aria-label="Browser sessions" className="flex flex-col divide-y rounded-lg border">
      {sessions.map((s) => (
        <li key={s.id}>
          <button type="button" aria-pressed={openId === s.id} onClick={() => onOpen(s.id)} className="flex w-full min-w-0 flex-col gap-0.5 px-3 py-2 text-left hover:bg-accent aria-pressed:bg-accent focus-ring-inset">
            <span className="flex items-center gap-2 text-sm font-medium"><span className="truncate">{s.agent}</span><span className="text-xs font-normal text-muted-foreground">{s.profile}{s.live ? " · open now" : ""}</span></span>
            {s.lastTarget && <Truncate className="text-xs text-muted-foreground">{s.lastTarget}</Truncate>}
            <span className="text-xs text-muted-foreground">{new Date(s.lastTs).toLocaleString()} · {counts(s)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Filters({ value, onChange }: { value: HistoryFilters; onChange: (f: HistoryFilters) => void }) {
  const field = (key: keyof HistoryFilters, label: string, type = "text") => (
    <label className="flex min-w-32 flex-1 flex-col gap-1 text-xs text-muted-foreground">{label}
      <Input type={type} value={value[key]} onChange={(e) => onChange({ ...value, [key]: e.target.value })} />
    </label>
  );
  return <div role="search" aria-label="Filter history" className="flex flex-wrap gap-3">{field("agent", "Agent")}{field("profile", "Profile")}{field("from", "From", "date")}{field("to", "To", "date")}</div>;
}

/** One session's timeline, fetched when opened. */
function Detail({ id }: { id: string }) {
  const { data, error, loading } = useApi<{ rows: LedgerRow[] }>(`${HISTORY}/${encodeURIComponent(id)}`);
  if (error && !data) return <p role="alert" className="text-sm text-tone-danger-fg">Couldn't load this history. {error.message}</p>;
  if (loading || !data) return <Skeleton label="Loading the timeline" rows={5} />;
  return <HistoryTimeline rows={data.rows} />;
}

/** The Browser page's History tab: every session an agent used, closed ones too, with filters, a page at a time and each one's timeline. */
export function BrowserHistory() {
  const [filters, setFilters] = useState(NO_FILTERS);
  const [page, setPage] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const { data, error, loading } = useApi<{ sessions: Listed[]; total: number }>(HISTORY, historyQuery(filters, page));
  const change = (f: HistoryFilters) => { setFilters(f); setPage(0); };
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / HISTORY_PAGE));
  return (
    <div className="flex flex-col gap-3">
      <Filters value={filters} onChange={change} />
      {error && !data ? <p role="alert" className="text-sm text-tone-danger-fg">Couldn't load the history. {error.message}</p>
        : loading || !data ? <Skeleton label="Loading the history" />
        : data.sessions.length === 0 ? <EmptyState icon={History} title="No browser history" line="Sessions an agent used show here after they close, with what it did and a picture of each page." size="compact" />
        : (
          <div className="grid gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
            <div className="flex flex-col gap-2">
              <HistoryList sessions={data.sessions} openId={openId} onOpen={setOpenId} />
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)}>Newer</Button>
                <span>Page {page + 1} of {pages}</span>
                <Button size="sm" variant="outline" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Older</Button>
              </div>
            </div>
            {openId ? <Detail id={openId} /> : <p className="text-sm text-muted-foreground">Pick a session to see its timeline.</p>}
          </div>
        )}
    </div>
  );
}
