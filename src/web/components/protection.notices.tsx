import { useEffect, useState } from "react";
import { Folder, Info, Shield } from "lucide-react";
import type { AuditResponse } from "../../server/policy.types.ts";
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

export const NOTHING_YET = "Nothing yet. Pushes, folder deletes, secret files and a manager's changes appear here.";
const FACET = { decision: ["Outcome", Info], role: ["Agent", NAV_ICON.roles], cap: ["What", Shield], project: ["Project", Folder] } as const;
const OUTCOME: Record<string, string> = { notice: "Happened", ask: "Asked you", allow: "Allowed", deny: "Blocked", block: "Sent back to work", error: "Failed" };
const label = (id: keyof typeof FACET, v: string) =>
  (id === "decision" ? OUTCOME[v] : id === "role" ? agentLabel(v) : id === "project" ? fmtProject(v) : CAP_PLAIN[v as keyof typeof CAP_PLAIN]) ?? v;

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
    id, label: FACET[id][0], icon: FACET[id][1], selected: state.filters[id] ?? [],
    options: auditFacet(data, id).map((o) => ({ ...o, label: label(id, o.value) })),
    onChange: (next) => go({ filters: { ...state.filters, [id]: next } }),
  }));
  const reset = () => go({ q: "", filters: {} });
  const groups = data ? groupNotices(data.items) : undefined;
  return (
    <Panel title="What happened">
      <p className="min-h-5 text-sm text-muted-foreground">{data && LOG_DETAIL_NOTE[data.logDetail]}</p>
      <TableToolbar search={{ value: state.q, onChange: (q) => go({ q }), placeholder: "Search agent, file, folder or command…", label: "Search what happened" }} facets={facets} onReset={reset}
        summary={<span className="tabular-nums">{auditCountLabel(data?.total, !!error)}</span>} />
      {error && !data && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-tone-danger-fg">Couldn't load what happened. {error.message}</span>
          <Button size="sm" variant="outline" onClick={() => setRetry((n) => n + 1)}>Try again</Button>
        </div>
      )}
      {!data && !error && loading && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
      {groups?.length === 0 && (filtered
        ? <div className="py-6 text-center text-sm text-muted-foreground"><NoMatchState noun="notices" onReset={reset} /></div>
        : <EmptyState size="compact" bot="manager" title="All quiet" line={NOTHING_YET} />)}
      {groups && groups.length > 0 && (
        <ul aria-label="What happened" aria-busy={stale || undefined} className={`flex flex-col divide-y transition-opacity ${stale ? "opacity-60" : ""}`}>
          {groups.map((g) => <NoticeRow key={g.row.id} group={g} />)}
        </ul>
      )}
      {/* One page needs no pager: its count already sits in the toolbar. */}
      {!error && (data?.total ?? 0) > state.size && <TablePagination label="What happened" noun="notices" page={state.page} pageSize={state.size} total={data?.total ?? 0} onPage={(page) => go({ page })} onPageSize={(size) => go({ size })} />}
    </Panel>
  );
}
