import { useEffect, useState } from "react";
import { Folder, Info, Shield } from "lucide-react";
import { words } from "../../lang/lang.ts";
import type { AuditResponse } from "../../server/policy.types.ts";
import type { WindowsView } from "../../server/windows.api.ts";
import { WindowRow } from "@/components/windows.row.tsx";
import { gapsBetween, WINDOWS_API } from "@/lib/windows.rows.ts";
import type { PageProps } from "@/lib/page.props.ts";
import { NoMatchState } from "@/components/client.table.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import type { FacetDef } from "@/components/facet.filter.tsx";
import { NoticeRow } from "@/components/notice.row.tsx";
import { Panel } from "@/components/panel.tsx";
import { TablePagination } from "@/components/table.pagination.tsx";
import { TableToolbar } from "@/components/table.toolbar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useApi } from "@/lib/api.client.ts";
import { fmtProject } from "@/lib/format.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { groupNotices, LOG_DETAIL_NOTE } from "@/lib/notice.detail.ts";
import { markSeen } from "@/lib/notices.unread.ts";
import { AUDIT_FACET_IDS, AUDIT_SPEC, auditApi, auditCountLabel, auditFacet, auditHref } from "@/lib/policy.audit.query.ts";
import { agentLabel, CAP_PLAIN } from "@/lib/protection.text.ts";
import { parseTableQuery, patchTable, type TableState } from "@/lib/table.query.ts";

const SAY = words(
  {
    title: "What happened", quiet: "All quiet", nothing: "Nothing yet. Pushes, folder deletes, secret files and a manager's changes appear here.",
    facet: { decision: "Outcome", role: "Agent", cap: "What", project: "Project" },
    outcome: { notice: "Happened", ask: "Asked you", allow: "Allowed", deny: "Blocked", block: "Sent back to work", error: "Failed" },
    placeholder: "Search agent, file, folder or command…", search: "Search what happened",
    failed: (why: string) => `Couldn't load what happened. ${why}`, retry: "Try again", loading: "Loading…",
    noun: "notices",
  },
  {
    title: "Yang terjadi", quiet: "Semua tenang", nothing: "Belum ada apa-apa. Push, penghapusan folder, file rahasia, dan perubahan oleh manager muncul di sini.",
    facet: { decision: "Hasil", role: "Agent", cap: "Apa", project: "Proyek" },
    outcome: { notice: "Terjadi", ask: "Bertanya kepada Anda", allow: "Diizinkan", deny: "Diblokir", block: "Disuruh lanjut", error: "Gagal" },
    placeholder: "Cari agent, file, folder, atau perintah…", search: "Cari di yang terjadi",
    failed: (why) => `Tidak bisa memuat yang terjadi. ${why}`, retry: "Coba lagi", loading: "Memuat…",
    noun: "kejadian",
  },
);
export const nothingYet = (): string => SAY().nothing;
const FACET_ICON = { decision: Info, role: NAV_ICON.roles, cap: Shield, project: Folder } as const;
const label = (id: keyof typeof FACET_ICON, v: string) =>
  (id === "decision" ? (SAY().outcome as Record<string, string>)[v] : id === "role" ? agentLabel(v) : id === "project" ? fmtProject(v) : CAP_PLAIN[v as keyof typeof CAP_PLAIN]) ?? v;

/** "What happened": every recorded notice and decision, newest first, identical neighbours grouped. Only Activity passes `seen`: looking at it there reads the sidebar's count. */
export function WhatHappened({ since, range, dataVersion, params, path, extra, seen = false }: PageProps & { path?: string; extra?: Record<string, string>; seen?: boolean }) {
  const state = parseTableQuery(params, AUDIT_SPEC);
  const go = (patch: Partial<TableState>) => (location.hash = auditHref(patchTable(state, patch), range, path, extra));
  const [retry, setRetry] = useState(0);
  const req = auditApi(since, state, range);
  const { data, loading, stale, error } = useApi<AuditResponse>(req.path, req.query, dataVersion + retry);
  const filtered = !!state.q || Object.values(state.filters).some((v) => v.length);
  const newest = state.page === 1 && !filtered && !stale ? data?.items[0]?.ts : undefined;
  useEffect(() => { if (seen && newest) markSeen(newest); }, [seen, newest]);
  const facets: FacetDef[] = AUDIT_FACET_IDS.map((id) => ({
    id, label: SAY().facet[id], icon: FACET_ICON[id], selected: state.filters[id] ?? [],
    options: auditFacet(data, id).map((o) => ({ ...o, label: label(id, o.value) })),
    onChange: (next) => go({ filters: { ...state.filters, [id]: next } }),
  }));
  const reset = () => go({ q: "", filters: {} });
  const groups = data ? groupNotices(data.items) : undefined;
  // Window gaps have no outcome, agent or project, so a filtered list leaves them out. A page covers the time from its
  // last row up to the page before it, which is why that page's last row is read too.
  const windows = useApi<WindowsView>(filtered ? null : WINDOWS_API, { since }, dataVersion + retry).data;
  const prior = auditApi(since, { ...state, page: state.page - 1 }, range);
  const newer = useApi<AuditResponse>(!filtered && state.page > 1 ? prior.path : null, prior.query, dataVersion + retry).data;
  const upper = state.page === 1 ? Infinity : Date.parse(newer?.items.at(-1)?.ts ?? "");
  const lower = data && state.page * state.size < data.total ? Date.parse(data.items.at(-1)?.ts ?? "") : -Infinity;
  const rows = data && groups && [
    ...groups.map((g) => ({ at: Date.parse(g.row.ts), node: <NoticeRow key={g.row.id} group={g} /> })),
    ...gapsBetween(windows?.gaps ?? [], lower, upper).map((g) => ({ at: Date.parse(g.to), node: <WindowRow key={g.from} gap={g} /> })),
  ].sort((a, b) => b.at - a.at);
  const t = SAY();
  return (
    <Panel title={t.title}>
      <p className="min-h-5 text-sm text-muted-foreground">{data && LOG_DETAIL_NOTE[data.logDetail]}</p>
      <TableToolbar search={{ value: state.q, onChange: (q) => go({ q }), placeholder: t.placeholder, label: t.search }} facets={facets} onReset={reset}
        // A zero right above a window row reads as "nothing here" while something is.
        summary={data?.total === 0 && rows?.length ? undefined : <span className="tabular-nums">{auditCountLabel(data?.total, !!error)}</span>} />
      {error && !data && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-tone-danger-fg">{t.failed(error.message)}</span>
          <Button size="sm" variant="outline" className="max-sm:min-h-11" onClick={() => setRetry((n) => n + 1)}>{t.retry}</Button>
        </div>
      )}
      {!data && !error && loading && <p role="status" className="text-sm text-muted-foreground">{t.loading}</p>}
      {rows?.length === 0 && (filtered
        ? <div className="py-6 text-center text-sm text-muted-foreground"><NoMatchState noun="notices" onReset={reset} /></div>
        : <EmptyState size="compact" bot="manager" title={t.quiet} line={t.nothing} />)}
      {rows && rows.length > 0 && (
        <ul aria-label={t.title} aria-busy={stale || undefined} className={`flex flex-col divide-y transition-opacity ${stale ? "opacity-60" : ""}`}>
          {rows.map((r) => r.node)}
        </ul>
      )}
      {/* One page needs no pager: its count already sits in the toolbar. */}
      {!error && (data?.total ?? 0) > state.size && <TablePagination label={t.title} noun={t.noun} page={state.page} pageSize={state.size} total={data?.total ?? 0} onPage={(page) => go({ page })} onPageSize={(size) => go({ size })} />}
    </Panel>
  );
}
