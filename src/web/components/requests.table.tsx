import { useState } from "react";
import type { RequestRow, RequestsResponse } from "../../server/session.detail.types.ts";
import { NoMatchState } from "@/components/client.table.tsx";
import { DataTable } from "@/components/data.table.tsx";
import { GroupedRequests } from "@/components/requests.grouped.tsx";
import { requestColumns } from "@/components/requests.columns.tsx";
import { TablePagination } from "@/components/table.pagination.tsx";
import { TableToolbar } from "@/components/table.toolbar.tsx";
import type { RoleMeta } from "@/lib/color.tokens.ts";
import { useApi } from "@/lib/api.client.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { useHashRoute, withParams } from "@/lib/hash.route.ts";
import { requestFacets } from "@/lib/requests.facets.ts";
import { REQUEST_SPEC, requestsPath } from "@/lib/requests.query.ts";
import { useViewPrefs } from "@/lib/use.view.prefs.ts";
import { NO_GROUP, parseTableQuery, patchTable, tableParams, type TableState } from "@/lib/table.query.ts";

const TABLE_ID = "requests";
const SAY = words(
  {
    none: "No grouping", agent: "Agent", model: "Model", stop: "Stop", noun: "requests", noneYet: "No requests yet. They appear after this session makes its first model call.",
    search: "Search requests…", searchLabel: "Search requests", loading: "Loading…", total: (n: number) => plural(n, "request"), label: "Requests", failed: (why: string) => `Couldn't load requests. ${why}`,
  },
  {
    none: "Tanpa kelompok", agent: "Agent", model: "Model", stop: "Alasan berhenti", noun: "permintaan", noneYet: "Belum ada permintaan. Muncul setelah sesi ini memanggil model untuk pertama kali.",
    search: "Cari permintaan…", searchLabel: "Cari permintaan", loading: "Memuat…", total: (n) => `${fmtInt(n)} permintaan`, label: "Permintaan", failed: (why) => `Permintaan tidak bisa dimuat. ${why}`,
  },
);

/** Server-side requests table of one session; sort, page, group and facets live in the URL hash. */
export function RequestsTable({ sessionId, roles, tick = 0 }: { sessionId: string; roles?: readonly RoleMeta[]; tick?: number }) {
  const columns = requestColumns(roles);
  const route = useHashRoute();
  const state = parseTableQuery(route.params, REQUEST_SPEC);
  const grouped = state.group !== NO_GROUP;
  const go = (patch: Partial<TableState>) => (location.hash = withParams(route, tableParams(patchTable(state, patch), REQUEST_SPEC)));
  const [retry, setRetry] = useState(0);
  const { hidden, density, toggleCol, setDensity } = useViewPrefs(TABLE_ID);

  // Grouped mode still needs facet counts and the total: ask the flat endpoint for a single row.
  const flat = useApi<RequestsResponse>(
    requestsPath(sessionId),
    { ...state.filters, q: state.q, sort: state.sort, dir: state.dir, page: grouped ? 1 : state.page, pageSize: grouped ? 1 : state.size, facets: 1 },
    retry + tick,
  );
  const filtered = state.q !== "" || Object.values(state.filters).some((v) => v.length > 0);
  const reset = () => go({ q: "", filters: {}, group: NO_GROUP });
  const t = SAY();
  const empty = filtered ? <NoMatchState noun={t.noun} onReset={reset} /> : t.noneYet;
  const total = flat.data?.total;

  return (
    <div className="flex flex-col gap-3">
      <TableToolbar
        search={{ value: state.q, onChange: (q) => go({ q }), placeholder: t.search, label: t.searchLabel }}
        facets={requestFacets(flat.data?.facets, state, (filters) => go({ filters }), roles)}
        group={{ value: state.group, options: [{ value: "none", label: t.none }, { value: "agent", label: t.agent }, { value: "family", label: t.model }, { value: "stop", label: t.stop }], onChange: (group) => go({ group }) }}
        view={{
          columns: columns.slice(1).map((c) => ({ id: c.id, label: String(c.header), visible: !hidden.includes(c.id) })),
          onToggle: toggleCol,
          density,
          onDensity: setDensity,
        }}
        onReset={reset}
        summary={total === undefined ? t.loading : t.total(total)}
      />
      {grouped ? (
        <GroupedRequests key={`${state.group}|${state.sort}|${state.dir}|${state.q}|${JSON.stringify(state.filters)}`} sessionId={sessionId} state={state} go={go} columns={columns} hidden={hidden} density={density} empty={empty} roles={roles} tick={tick} />
      ) : (
        <>
          <DataTable<RequestRow>
            label={t.label}
            rows={flat.data?.items}
            columns={columns}
            rowKey={(r) => r.message_id}
            sort={{ key: state.sort, dir: state.dir }}
            onSort={(s) => go({ sort: s.key, dir: s.dir })}
            hidden={hidden}
            density={density}
            loading={flat.loading}
            error={flat.error && new Error(t.failed(flat.error.message))}
            onRetry={() => setRetry((n) => n + 1)}
            empty={empty}
          />
          {flat.data && !flat.error && (
            <TablePagination label={t.label} noun={t.noun}page={state.page} pageSize={state.size} total={flat.data.total} onPage={(page) => go({ page })} onPageSize={(size) => go({ size })} />
          )}
        </>
      )}
    </div>
  );
}
