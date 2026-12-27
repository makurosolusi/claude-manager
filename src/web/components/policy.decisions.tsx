import { useState } from "react";
import { FolderGit2, Gavel, ShieldAlert, ShieldCheck } from "lucide-react";
import { ProjectName } from "@/components/name.mark.tsx";
import { ActivityDigest } from "@/components/activity.digest.tsx";
import { NoMatchState } from "@/components/client.table.tsx";
import { useManagerLabel } from "@/components/notes.author.tsx";
import type { FacetDef } from "@/components/facet.filter.tsx";
import { Panel } from "@/components/panel.tsx";
import { TableToolbar } from "@/components/table.toolbar.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { foldDays, fromDecisions } from "@/lib/activity.feed.ts";
import { useApi } from "@/lib/api.client.ts";
import {
  DECISION_BADGE, DECISION_PROJECTS_PATH, DECISIONS_PATH, fetchDecisions, RISK_TONE, riskFlags, type DecisionProjectsResponse, type DecisionRecord, type DecisionsResponse,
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
    project: "Project", outcome: "Outcome", retry: "Try again",
    risk: { low: "Low risk", medium: "Medium risk", high: "High risk" },
    placeholder: "Search loaded decisions…", search: "Search decisions",
    loaded: (n: number, more: boolean) => `${plural(n, "decision")} loaded${more ? ", more available" : ""}`,
    loading: "Loading…", more: "Load more", noun: "decisions", openChat: "Open chat", all: "All decisions",
    couldntMore: (why: string) => couldnt("load more decisions", why),
    couldntLoad: (why: string) => couldnt("load manager decisions", why),
  },
  {
    title: "Keputusan manager", none: "Belum ada keputusan manager.", note: "Setiap kali helper butuh izin: apa yang diputuskan managernya, dan alasannya.",
    project: "Proyek", outcome: "Hasil", retry: "Coba lagi",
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
      <span className="flex max-w-full flex-wrap items-center gap-x-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
        {r.worker && <span>{r.worker} ·</span>}
        {fmtProject(r.project) && <ProjectName name={fmtProject(r.project)} />}
        {flags && <span>· {flags}</span>}
      </span>
      <a href={r.managerId ? hashHref(`/managers/${encodeURIComponent(r.managerId)}`) : hashHref("/logs", { source: "decisions" })}
        className="focus-ring-inset inline-flex items-center rounded-sm underline underline-offset-4 max-sm:min-h-11">{r.managerId ? t.openChat : t.all}</a>
    </div>
  );
}

/** Facet definitions: project (every project in the log) and decision. One value each, since the API filters by one. Counts cover the loaded rows. */
export function decisionFacets(state: TableState, items: DecisionRecord[], projects: string[], go: (patch: Partial<TableState>) => void): FacetDef[] {
  const pick = (id: string) => (next: string[]) => go({ filters: { ...state.filters, [id]: next.slice(-1) } });
  const byProject = countBy(items, (r) => r.project);
  const byDecision = countBy(items, (r) => r.decision);
  const names = [...new Set([...projects, ...(state.filters.project ?? [])])].sort();
  return [
    { id: "project", label: SAY().project, icon: FolderGit2, selected: state.filters.project ?? [], onChange: pick("project"), options: names.map((p) => ({ value: p, label: fmtProject(p), count: byProject.get(p) ?? 0 })) },
    { id: "decision", label: SAY().outcome, icon: Gavel, selected: state.filters.decision ?? [], onChange: pick("decision"),
      options: (Object.keys(DECISION_BADGE) as Decision[]).map((d) => ({ value: d, label: DECISION_BADGE[d].label, tone: DECISION_BADGE[d].tone, icon: DECISION_BADGE[d].icon, count: byDecision.get(d) ?? 0 })) },
  ];
}

/** The managers' decision log in the digest's rows, newest first. Filters live in the URL (`params`, default: the current hash) so links deep-link; read-only. */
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
    <Panel icon={ShieldCheck} title={t.title}>
      <p className="text-sm text-muted-foreground">{t.note}</p>
      <TableToolbar search={{ value: state.q, onChange: (q) => go({ q }), placeholder: t.placeholder, label: t.search }}
        facets={decisionFacets(state, loaded, known, go)} onReset={reset}
        summary={<span className="tabular-nums">{rows ? t.loaded(rows.length, next !== undefined) : t.loading}</span>} />
      {error && !data && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-tone-danger-fg">{t.couldntLoad(error.message)}</span>
          <Button size="sm" variant="outline" className={BTN} onClick={() => setRetry((n) => n + 1)}>{t.retry}</Button>
        </div>
      )}
      {loading && !data && !error && <p role="status" className="text-sm text-muted-foreground">{t.loading}</p>}
      {rows?.length === 0 && <div className="py-6 text-center text-sm text-muted-foreground">{filtered ? <NoMatchState noun={t.noun} onReset={reset} /> : t.none}</div>}
      {rows && <ActivityDigest rows={foldDays(fromDecisions(rows), Date.now())} />}
      {moreError && <p role="alert" className="text-sm text-muted-foreground">{moreError}</p>}
      {data && next !== undefined && (
        <div><Button size="sm" variant="outline" className={BTN} busy={busy && "look"} disabled={busy} onClick={() => void loadMore()}>{busy ? t.loading : t.more}</Button></div>
      )}
    </Panel>
  );
}

/** Keeps a `source` (or `tab`) param when rewriting the URL, so filters on a switchable page do not drop the switch. */
const sourceOf = (p: URLSearchParams): Record<string, string> =>
  Object.fromEntries(["source", "tab", "range"].flatMap((k) => (p.get(k) ? [[k, p.get(k)!]] : [])));
