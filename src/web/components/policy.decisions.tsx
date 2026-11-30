import { useState } from "react";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { Panel } from "@/components/panel.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table.tsx";
import { useApi } from "@/lib/api.client.ts";
import {
  DECISION_BADGE, DECISION_PROJECTS_PATH, DECISIONS_PATH, fetchDecisions, managerLabel, RISK_TONE, riskFlags, type DecisionFilters, type DecisionProjectsResponse, type DecisionRecord, type DecisionsResponse,
} from "@/lib/decisions.client.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { fmtProject } from "@/lib/format.ts";
import { ShieldAlert } from "lucide-react";
import type { Decision } from "../../policy/decisions.log.ts";

export const DECISIONS_TITLE = "Manager decisions";
export const NO_DECISIONS = "No manager decisions yet.";
const NOTE = "Every time a worker needed a permission, what its manager decided and why.";
const SELECT = "h-11 rounded-md border border-input bg-background px-2 text-sm outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:h-8";
const BTN = "min-h-11 sm:min-h-0";

/** The table, data-free so tests can render it. */
export function DecisionsTable({ items }: { items: DecisionRecord[] }) {
  if (!items.length) return <p className="text-sm text-muted-foreground">{NO_DECISIONS}</p>;
  return (
    <Table className="min-w-[56rem]">
      <TableHeader>
        <TableRow>
          {["When", "Project", "Manager", "Worker", "What", "Decision", "Reason", "Risk"].map((h) => <TableHead key={h}>{h}</TableHead>)}
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((r) => {
          const b = DECISION_BADGE[r.decision];
          const flags = riskFlags(r.riskCheck);
          return (
            <TableRow key={r.id}>
              <TableCell><RelativeTime iso={r.at} /></TableCell>
              <TableCell title={r.project} className="max-w-40 truncate">{fmtProject(r.project)}</TableCell>
              <TableCell className="whitespace-nowrap">{managerLabel(r)}</TableCell>
              <TableCell><span className="flex items-center gap-1.5"><AgentAvatar role={r.worker} size={20} decorative />{r.worker}</span></TableCell>
              <TableCell title={r.summary} className="max-w-60 truncate font-mono text-xs">{r.summary ?? "—"}</TableCell>
              <TableCell><ToneBadge tone={b.tone} icon={b.icon}>{b.label}</ToneBadge></TableCell>
              <TableCell className="min-w-60 whitespace-normal break-words text-sm">{r.reason}</TableCell>
              <TableCell className="whitespace-normal">
                <ToneBadge tone={RISK_TONE[r.riskCheck.risk]} icon={ShieldAlert}>{`${r.riskCheck.risk[0]!.toUpperCase()}${r.riskCheck.risk.slice(1)} risk`}</ToneBadge>
                {flags && <span className="mt-1 block text-xs text-muted-foreground">{flags}</span>}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

/** Project and decision filters; the project list is every project in the log. */
export function DecisionFiltersBar({ filters, projects, onChange }: { filters: DecisionFilters; projects: string[]; onChange: (f: DecisionFilters) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      <select aria-label="Project" value={filters.project ?? ""} className={`${SELECT} max-w-full`} onChange={(e) => onChange({ ...filters, project: e.target.value || undefined })}>
        <option value="">All projects</option>
        {projects.map((p) => <option key={p} value={p}>{fmtProject(p)}</option>)}
      </select>
      <select aria-label="Decision" value={filters.decision ?? ""} className={SELECT} onChange={(e) => onChange({ ...filters, decision: (e.target.value || undefined) as Decision | undefined })}>
        <option value="">All decisions</option>
        {(Object.keys(DECISION_BADGE) as Decision[]).map((d) => <option key={d} value={d}>{DECISION_BADGE[d].label}</option>)}
      </select>
    </div>
  );
}

/** Advanced on the Protection page: the managers' decision log, newest first, for the owner to review. Read-only. */
export function PolicyDecisions({ tick }: { tick: number }) {
  const [filters, setFilters] = useState<DecisionFilters>({});
  const [more, setMore] = useState<{ key: string; items: DecisionRecord[]; next?: number }>({ key: "", items: [] });
  const [busy, setBusy] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const key = JSON.stringify(filters);
  const { data, error, loading } = useApi<DecisionsResponse>(DECISIONS_PATH, { project: filters.project, decision: filters.decision }, tick);
  const extra = more.key === key ? more : { key, items: [] as DecisionRecord[], next: undefined };
  const items = [...(data?.items ?? []), ...extra.items];
  const next = extra.items.length ? extra.next : data?.next;
  const known = useApi<DecisionProjectsResponse>(DECISION_PROJECTS_PATH, {}, tick).data?.projects ?? [];
  const projects = [...new Set([...known, ...(filters.project ? [filters.project] : [])])].sort();

  const loadMore = async () => {
    setBusy(true);
    setMoreError(null);
    try {
      const page = await fetchDecisions(filters, next);
      setMore({ key, items: [...extra.items, ...page.items], next: page.next });
    } catch (e) {
      setMoreError(couldnt("load more decisions", (e as Error).message));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title={DECISIONS_TITLE}>
      <p className="text-sm text-muted-foreground">{NOTE}</p>
      <DecisionFiltersBar filters={filters} projects={projects} onChange={setFilters} />
      {loading && !data && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
      {error && !data && <p role="alert" className="text-sm text-muted-foreground">{couldnt("load manager decisions", error.message)}</p>}
      {data && <DecisionsTable items={items} />}
      {moreError && <p role="alert" className="text-sm text-muted-foreground">{moreError}</p>}
      {data && next !== undefined && (
        <div><Button size="sm" variant="outline" className={BTN} disabled={busy} onClick={() => void loadMore()}>{busy ? "Loading…" : "Load more"}</Button></div>
      )}
    </Panel>
  );
}
