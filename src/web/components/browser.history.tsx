import { useEffect, useState } from "react";
import { History, MousePointerClick } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { HistoryDetail } from "@/components/browser.history.detail.tsx";
import { HistoryFiltersBar } from "@/components/browser.history.filters.tsx";
import { HistoryList, type HistoryManager, type Listed } from "@/components/browser.history.list.tsx";
import { Button } from "@/components/ui/button.tsx";
import { SkeletonBar } from "@/components/ui/skeleton.tsx";
import { useApi } from "@/lib/api.client.ts";
import { filterCount, HISTORY_PAGE, historyQuery, NO_FILTERS, type HistoryFilters } from "@/lib/browser.history.view.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    loading: "Loading the history", failed: (why: string) => `Couldn't load the history. ${why}`,
    noMatch: "No sessions match", noMatchLine: "Try another manager, project or outcome, or clear the filters.", clear: "Clear filters",
    emptyTitle: "No browser history yet", emptyLine: "Each session an agent uses shows here, with how it ended, every step and a picture of each page.",
    pages: "History pages", newer: "Newer", older: "Older", page: (n: number, of: number) => `Page ${n} of ${of}`, pick: "Pick a session to see its steps.",
    ofProfile: (name: string) => `Only profile ${name}.`, allProfiles: "Show all", unknownSession: "That session is not in the history.",
  },
  {
    loading: "Memuat riwayat", failed: (why) => `Riwayat tidak bisa dimuat. ${why}`,
    noMatch: "Tidak ada sesi yang cocok", noMatchLine: "Coba manager, proyek, atau hasil lain, atau hapus filternya.", clear: "Hapus filter",
    emptyTitle: "Belum ada riwayat browser", emptyLine: "Setiap sesi yang dipakai agent muncul di sini, dengan hasil akhirnya, semua langkah, dan gambar tiap halaman.",
    pages: "Halaman riwayat", newer: "Lebih baru", older: "Lebih lama", page: (n, of) => `Halaman ${n} dari ${of}`, pick: "Pilih sesi untuk melihat langkahnya.",
    ofProfile: (name) => `Hanya profil ${name}.`, allProfiles: "Tampilkan semua", unknownSession: "Sesi itu tidak ada di riwayat.",
  },
);

const HISTORY = "/api/browser/history";
const SKELETON_ROWS = 4;

/** Grey rows shaped like the list while the first page loads. */
function ListSkeleton() {
  return (
    <div role="status" aria-busy className="flex flex-col gap-2">
      <span className="sr-only">{SAY().loading}</span>
      <SkeletonBar className="h-3 w-16" />
      {Array.from({ length: SKELETON_ROWS }, (_, i) => (
        <div key={i} className="flex flex-col gap-2 rounded-lg border p-3"><SkeletonBar className="h-4 w-1/2" /><SkeletonBar className="h-3.5 w-3/4" /><SkeletonBar className="h-3 w-1/3" /></div>
      ))}
    </div>
  );
}

interface Props { managers?: readonly HistoryManager[]; now?: number; /** `open=` of the address: the session to show. */ linked?: string | null; /** `profile=` of the address. */ profile?: string | null }

/** The most sessions the lookup of a linked one reads; its time span already narrows them to the ones around it. */
const LOOKUP_LIMIT = 200;

/** A session named in the address, wherever it is in the history: its timeline gives the time span, the list in that span gives its summary. */
function useLinkedSession(id: string | null): { session: Listed | null; unknown: boolean } {
  const timeline = useApi<{ rows: { ts: number }[] }>(id === null ? null : `${HISTORY}/${encodeURIComponent(id)}`);
  const rows = timeline.data?.rows;
  const span = id !== null && rows?.length ? { from: rows[0]!.ts, to: rows.at(-1)!.ts, limit: LOOKUP_LIMIT } : null;
  const list = useApi<{ sessions: Listed[] }>(span ? HISTORY : null, span ?? {});
  const session = list.data?.sessions.find((s) => s.id === id) ?? null;
  const settled = Boolean(timeline.error) || (rows !== undefined && (!rows.length || list.data !== undefined));
  return { session, unknown: id !== null && settled && !session };
}

/** The Browser page's History tab: sessions by day with their outcome, filters, a page at a time, and the picked one's steps beside (a full-screen sheet on a phone). */
export function BrowserHistory({ managers = [], now = Date.now(), linked = null, profile = null }: Props) {
  const [filters, setFilters] = useState(NO_FILTERS);
  const [page, setPage] = useState(0);
  const [openId, setOpenId] = useState<string | null>(linked);
  useEffect(() => setOpenId(linked), [linked]);
  useEffect(() => setPage(0), [profile]);
  const { data, error, loading } = useApi<{ sessions: Listed[]; total: number }>(HISTORY, { ...historyQuery(filters, page, managers), ...(profile ? { profile } : {}) });
  const change = (f: HistoryFilters) => { setFilters(f); setPage(0); setOpenId(null); };
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / HISTORY_PAGE));
  const listed = data?.sessions.find((s) => s.id === openId) ?? null;
  const link = useLinkedSession(!listed && openId === linked ? linked : null);
  const open = listed ?? link.session;
  const filtered = filterCount(filters) > 0 || profile !== null;
  const clear = () => { change(NO_FILTERS); if (profile !== null) location.hash = "#/browser?tab=history"; };
  const t = SAY();
  return (
    <div className="flex flex-col gap-3">
      <HistoryFiltersBar value={filters} onChange={change} managers={managers} />
      {profile !== null && (
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          {t.ofProfile(profile)}<a href="#/browser?tab=history" className="focus-ring rounded-sm underline underline-offset-2 max-sm:flex max-sm:min-h-11 max-sm:items-center">{t.allProfiles}</a>
        </p>
      )}
      {link.unknown && <p role="status" className="text-sm text-muted-foreground">{t.unknownSession}</p>}
      {error && !data ? <p role="alert" className="text-sm text-tone-danger-fg">{t.failed(error.message)}</p>
        : loading || !data ? <ListSkeleton />
        : data.sessions.length === 0 ? (filtered
          ? <EmptyState icon={History} title={t.noMatch} line={t.noMatchLine} action={{ label: t.clear, onClick: clear }} size="compact" />
          : <EmptyState icon={History} title={t.emptyTitle} line={t.emptyLine} size="compact" />)
        : (
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]">
            <div className="flex flex-col gap-3">
              <HistoryList sessions={data.sessions} managers={managers} openId={openId} onOpen={setOpenId} now={now} />
              {pages > 1 && (
                <nav aria-label={t.pages} className="flex items-center justify-between text-xs text-muted-foreground">
                  <Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)} className="max-sm:min-h-11">{t.newer}</Button>
                  <span>{t.page(page + 1, pages)}</span>
                  <Button size="sm" variant="outline" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)} className="max-sm:min-h-11">{t.older}</Button>
                </nav>
              )}
            </div>
            {open ? <HistoryDetail session={open} managers={managers} onBack={() => setOpenId(null)} />
              : <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground max-lg:hidden"><MousePointerClick aria-hidden className="size-5" />{t.pick}</div>}
          </div>
        )}
    </div>
  );
}
