import { useState } from "react";
import { Folder, Gavel, ShieldAlert } from "lucide-react";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { NoMatchState } from "@/components/client.table.tsx";
import { useManagerLabel } from "@/components/notes.author.tsx";
import { type Column, DataTable } from "@/components/data.table.tsx";
import type { FacetDef } from "@/components/facet.filter.tsx";
import { Panel } from "@/components/panel.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { TableToolbar } from "@/components/table.toolbar.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useApi } from "@/lib/api.client.ts";
import {
  DECISION_BADGE, DECISION_PROJECTS_PATH, DECISIONS_PATH, fetchDecisions, managerLabel, RISK_TONE, riskFlags, type DecisionProjectsResponse, type DecisionRecord, type DecisionsResponse,
} from "@/lib/decisions.client.ts";
import { countBy, decisionFilters, decisionsHref, DECISIONS_SPEC, matchesQuery } from "@/lib/decisions.query.ts";
import { couldnt, COULDNT } from "@/lib/error.copy.ts";
import { fmtInt, fmtProject, plural } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { hashHref, parseHash } from "@/lib/hash.route.ts";
import { parseTableQuery, patchTable, type TableState } from "@/lib/table.query.ts";
import type { Decision } from "../../policy/decisions.log.ts";

const SAY = words(
  {
    title: "Manager decisions", none: "No manager decisions yet.", note: "Every time a helper needed a permission, what its manager decided and why.",
    what: "What", when: "When", who: "Who", project: "Project", outcome: "Outcome",
    risk: { low: "Low risk", medium: "Medium risk", high: "High risk" },
    placeholder: "Search loaded decisions…", search: "Search decisions",
    loaded: (n: number, more: boolean) => `${plural(n, "decision")} loaded${more ? ", more available" : ""}`,
    loading: "Loading…", more: "Load more", noun: "decisions", openChat: "Open chat", all: "All decisions",
    couldntMore: (why: string) => couldnt("load more decisions", why),
    couldntLoad: (why: string) => couldnt("load manager decisions", why),
  },
  {
    title: "Keputusan manager", none: "Belum ada keputusan manager.", note: "Setiap kali helper butuh izin: apa yang diputuskan managernya, dan alasannya.",
    what: "Apa", when: "Kapan", who: "Siapa", project: "Proyek", outcome: "Hasil",
    risk: { low: "Risiko rendah", medium: "Risiko sedang", high: "Risiko tinggi" },
    placeholder: "Cari di keputusan yang termuat…", search: "Cari keputusan",
    loaded: (n, more) => `${fmtInt(n)} keputusan termuat${more ? ", masih ada lagi" : ""}`,
    loading: "Memuat…", more: "Muat lagi", noun: "keputusan", openChat: "Buka chat", all: "Semua keputusan",
    couldntMore: (why) => COULDNT("id")("memuat keputusan lainnya", why),
    couldntLoad: (why) => COULDNT("id")("memuat keputusan manager", why),
  },
);
export const noDecisions = (): string => SAY().none;
const BTN = "min-h-11 sm:min-h-0";

/** Who decided, by name. */
function Decider({ r }: { r: DecisionRecord }) {
  return <>{managerLabel(r, useManagerLabel())}</>;
}

/** Everything recorded about one decision, as opened under an Activity row. */
export function DecisionDetails({ r }: { r: DecisionRecord }) {
  const t = SAY();
  const b = DECISION_BADGE[r.decision];
  const flags = riskFlags(r.riskCheck);
  return (
    <div className="flex flex-col items-start gap-1 text-sm">
      <span className="flex flex-wrap items-center gap-1.5">
        <ToneBadge tone={b.tone} icon={b.icon}>{b.label}</ToneBadge>
        <ToneBadge tone={RISK_TONE[r.riskCheck.risk]} icon={ShieldAlert}>{t.risk[r.riskCheck.risk]}</ToneBadge>
      </span>
      {r.summary && <span className="font-mono text-xs [overflow-wrap:anywhere]">{r.summary}</span>}
      <span className="break-words">{r.reason}</span>
      <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
        {[r.worker, fmtProject(r.project), flags].filter(Boolean).join(" · ")}
      </span>
      <a href={r.managerId ? hashHref(`/managers/${encodeURIComponent(r.managerId)}`) : hashHref("/logs", { source: "decisions" })}
        className="focus-ring-inset inline-flex items-center rounded-sm underline underline-offset-4 max-sm:min-h-11">{r.managerId ? t.openChat : t.all}</a>
    </div>
  );
}

export const DECISION_COLUMNS: Column<DecisionRecord>[] = [
  { id: "what", get header() { return SAY().what; }, primary: true, fill: true, hideable: false, cell: (r) => (
    <span className="block whitespace-normal">
      <span title={r.summary} className="block truncate font-mono text-xs">{r.summary ?? "—"}</span>
      <span className="block break-words text-sm text-muted-foreground">{r.reason}</span>
    </span>
  ) },
  { id: "when", get header() { return SAY().when; }, width: "w-28", cell: (r) => <RelativeTime iso={r.at} /> },
  { id: "who", get header() { return SAY().who; }, hideBelow: "sm", cell: (r) => (
    <span className="block whitespace-nowrap"><span className="flex items-center gap-1.5"><AgentAvatar role={r.worker} size={20} decorative />{r.worker}</span><span className="block text-xs text-muted-foreground"><Decider r={r} /></span></span>
  ) },
  { id: "project", get header() { return SAY().project; }, hideBelow: "md", cell: (r) => <span title={r.project} className="block max-w-40 truncate">{fmtProject(r.project)}</span> },
  { id: "outcome", get header() { return SAY().outcome; }, cell: (r) => {
    const b = DECISION_BADGE[r.decision];
    const flags = riskFlags(r.riskCheck);
    return (
      <span className="flex flex-col items-start gap-1 whitespace-normal">
        <ToneBadge tone={b.tone} icon={b.icon}>{b.label}</ToneBadge>
        <ToneBadge tone={RISK_TONE[r.riskCheck.risk]} icon={ShieldAlert}>{SAY().risk[r.riskCheck.risk]}</ToneBadge>
        {flags && <span className="text-xs text-muted-foreground">{flags}</span>}
      </span>
    );
  } },
];

/** Facet definitions: project (every project in the log) and decision. One value each, since the API filters by one. Counts cover the loaded rows. */
export function decisionFacets(state: TableState, items: DecisionRecord[], projects: string[], go: (patch: Partial<TableState>) => void): FacetDef[] {
  const pick = (id: string) => (next: string[]) => go({ filters: { ...state.filters, [id]: next.slice(-1) } });
  const byProject = countBy(items, (r) => r.project);
  const byDecision = countBy(items, (r) => r.decision);
  const names = [...new Set([...projects, ...(state.filters.project ?? [])])].sort();
  return [
    { id: "project", label: SAY().project, icon: Folder, selected: state.filters.project ?? [], onChange: pick("project"), options: names.map((p) => ({ value: p, label: fmtProject(p), count: byProject.get(p) ?? 0 })) },
    { id: "decision", label: SAY().outcome, icon: Gavel, selected: state.filters.decision ?? [], onChange: pick("decision"),
      options: (Object.keys(DECISION_BADGE) as Decision[]).map((d) => ({ value: d, label: DECISION_BADGE[d].label, tone: DECISION_BADGE[d].tone, icon: DECISION_BADGE[d].icon, count: byDecision.get(d) ?? 0 })) },
  ];
}

/** The managers' decision log as a log table, newest first. Filters live in the URL (`params`, default: the current hash) so links deep-link; read-only. */
export function PolicyDecisions({ tick, params, path, extra }: { tick: number; params?: URLSearchParams; path?: string; extra?: Record<string, string> }) {
  const here = parseHash(location.hash);
  const state = parseTableQuery(params ?? here.params, DECISIONS_SPEC);
  const base = path ?? here.path;
  const go = (patch: Partial<TableState>) => (location.hash = decisionsHref(patchTable(state, patch), base, extra ?? sourceOf(params ?? here.params)));
  const filters = decisionFilters(state);
  const key = JSON.stringify(filters);
  const [more, setMore] = useState<{ key: string; items: DecisionRecord[]; next?: number }>({ key: "", items: [] });
  const [busy, setBusy] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const { data, error, loading } = useApi<DecisionsResponse>(DECISIONS_PATH, { project: filters.project, decision: filters.decision }, tick + retry);
  const known = useApi<DecisionProjectsResponse>(DECISION_PROJECTS_PATH, {}, tick).data?.projects ?? [];
  const extraPage = more.key === key ? more : { key, items: [] as DecisionRecord[], next: undefined };
  const loaded = [...(data?.items ?? []), ...extraPage.items];
  const next = extraPage.items.length ? extraPage.next : data?.next;
  const manager = useManagerLabel();
  const rows = data ? loaded.filter((r) => matchesQuery(r, state.q, manager)) : undefined;
  const filtered = !!state.q || !!filters.project || !!filters.decision;
  const reset = () => go({ q: "", filters: {} });

  const loadMore = async () => {
    setBusy(true);
    setMoreError(null);
    try {
      const page = await fetchDecisions(filters, next);
      setMore({ key, items: [...extraPage.items, ...page.items], next: page.next });
    } catch (e) {
      setMoreError(SAY().couldntMore((e as Error).message));
    } finally {
      setBusy(false);
    }
  };

  const t = SAY();
  return (
    <Panel title={t.title}>
      <p className="text-sm text-muted-foreground">{t.note}</p>
      <TableToolbar search={{ value: state.q, onChange: (q) => go({ q }), placeholder: t.placeholder, label: t.search }}
        facets={decisionFacets(state, loaded, known, go)} onReset={reset}
        summary={<span className="tabular-nums">{rows ? t.loaded(rows.length, next !== undefined) : t.loading}</span>} />
      <DataTable label={t.title} rows={rows} columns={DECISION_COLUMNS} rowKey={(r) => r.id} loading={loading && !data}
        error={error && !data ? new Error(t.couldntLoad(error.message)) : undefined} onRetry={() => setRetry((n) => n + 1)}
        empty={filtered ? <NoMatchState noun={t.noun} onReset={reset} /> : t.none} />
      {moreError && <p role="alert" className="text-sm text-muted-foreground">{moreError}</p>}
      {data && next !== undefined && (
        <div><Button size="sm" variant="outline" className={BTN} disabled={busy} onClick={() => void loadMore()}>{busy ? t.loading : t.more}</Button></div>
      )}
    </Panel>
  );
}

/** Keeps a `source` (or `tab`) param when rewriting the URL, so filters on a switchable page do not drop the switch. */
const sourceOf = (p: URLSearchParams): Record<string, string> =>
  Object.fromEntries(["source", "tab", "range"].flatMap((k) => (p.get(k) ? [[k, p.get(k)!]] : [])));
