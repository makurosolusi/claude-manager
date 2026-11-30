import { useEffect, useState } from "react";
import { Info, Shield } from "lucide-react";
import type { AuditResponse, AuditRow } from "../../server/policy.types.ts";
import type { PageProps } from "@/lib/page.props.ts";
import { NoMatchState } from "@/components/client.table.tsx";
import { type Column, DataTable } from "@/components/data.table.tsx";
import type { FacetDef } from "@/components/facet.filter.tsx";
import { Panel } from "@/components/panel.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { TablePagination } from "@/components/table.pagination.tsx";
import { TableToolbar } from "@/components/table.toolbar.tsx";
import { useApi } from "@/lib/api.client.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { markSeen } from "@/lib/notices.unread.ts";
import { AUDIT_FACET_IDS, AUDIT_SPEC, auditApi, auditCountLabel, auditFacet, auditHref } from "@/lib/policy.audit.query.ts";
import { agentLabel, CAP_PLAIN, noticeText } from "@/lib/protection.text.ts";
import { parseTableQuery, patchTable, type TableState } from "@/lib/table.query.ts";

export const NOTHING_YET = "Nothing yet. Pushes, folder deletes, secret files and a manager's changes appear here.";
const FACET = { decision: ["Outcome", Info], role: ["Agent", NAV_ICON.roles], cap: ["What", Shield] } as const;
const OUTCOME: Record<string, string> = { notice: "Happened", ask: "Asked you", allow: "Allowed", deny: "Stopped", block: "Sent back to work", error: "Failed" };
const label = (id: keyof typeof FACET, v: string) => (id === "decision" ? OUTCOME[v] : id === "role" ? agentLabel(v) : CAP_PLAIN[v as keyof typeof CAP_PLAIN]) ?? v;

export const NOTICE_COLUMNS: Column<AuditRow>[] = [
  { id: "what", header: "What", primary: true, fill: true, cell: (r) => <span className="block whitespace-normal">{noticeText(r)}</span>, hideable: false },
  { id: "time", header: "When", cell: (r) => <RelativeTime iso={r.ts} />, width: "w-28" },
];

/** "What happened": every recorded notice and decision, newest first. Only Activity passes `seen`: looking at it there reads the sidebar's count. */
export function WhatHappened({ since, range, dataVersion, params, path, seen = false }: PageProps & { path?: string; seen?: boolean }) {
  const state = parseTableQuery(params, AUDIT_SPEC);
  const go = (patch: Partial<TableState>) => (location.hash = auditHref(patchTable(state, patch), range, path));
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
  return (
    <Panel title="What happened">
      <p className="text-sm text-muted-foreground">For your information; nothing here waits for you. Commands and paths are never recorded.</p>
      <TableToolbar search={{ value: state.q, onChange: (q) => go({ q }), placeholder: "Search agent or rule…", label: "Search what happened" }} facets={facets} onReset={reset}
        summary={<span className="tabular-nums">{auditCountLabel(data?.total, !!error)}</span>} />
      <DataTable label="What happened" rows={data?.items} columns={NOTICE_COLUMNS} rowKey={(r) => r.id} loading={loading} stale={stale}
        error={error && new Error(`Couldn't load what happened. ${error.message}`)} onRetry={() => setRetry((n) => n + 1)}
        empty={filtered ? <NoMatchState noun="notices" onReset={reset} /> : NOTHING_YET} />
      {!error && <TablePagination label="What happened" noun="notices" page={state.page} pageSize={state.size} total={data?.total ?? 0} onPage={(page) => go({ page })} onPageSize={(size) => go({ size })} />}
    </Panel>
  );
}
