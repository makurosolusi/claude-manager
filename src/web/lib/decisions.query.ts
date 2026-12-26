import type { Decision } from "../../policy/decisions.log.ts";
import { DECISION_BADGE, managerLabel, type DecisionFilters, type DecisionRecord } from "@/lib/decisions.client.ts";
import { hashHref } from "@/lib/hash.route.ts";
import type { ManagerLabel } from "@/lib/plain.names.ts";
import { tableParams, type TableSpec, type TableState } from "@/lib/table.query.ts";

/** URL contract of the decision log: `project` and `decision` filters plus `q`; the server orders by time and pages by cursor. */
export const DECISIONS_SPEC: TableSpec = {
  sorts: [], defaultSort: "at", defaultDir: "desc", groups: [],
  facets: { project: "free", decision: Object.keys(DECISION_BADGE) },
};

/** API filters for the table state; the API takes one value per facet, so the first wins. */
export const decisionFilters = (s: TableState): DecisionFilters => ({
  project: s.filters.project?.[0] || undefined,
  decision: (s.filters.decision?.[0] || undefined) as Decision | undefined,
});

/** Hash link for the state at `path` (e.g. `/logs?source=decisions&project=x`); `extra` keeps unrelated params such as `source`. */
export const decisionsHref = (s: TableState, path: string, extra: Record<string, string> = {}): string =>
  hashHref(path, { ...extra, ...tableParams(s, DECISIONS_SPEC) });

/** Search is local (the API has no text query): matches loaded rows by worker, manager, project, command and reason. */
export function matchesQuery(r: DecisionRecord, q: string, manager?: ManagerLabel): boolean {
  const needle = q.trim().toLowerCase();
  return !needle || [r.worker, managerLabel(r, manager), r.project, r.summary, r.reason].some((v) => v?.toLowerCase().includes(needle));
}

/** Counts per value among the loaded rows, for the facet badges. */
export function countBy(items: DecisionRecord[], pick: (r: DecisionRecord) => string): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of items) out.set(pick(r), (out.get(pick(r)) ?? 0) + 1);
  return out;
}
