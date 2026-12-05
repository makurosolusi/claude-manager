import type { Database } from "bun:sqlite";
import type { FacetCount, Page } from "../server/dashboard.types.ts";
import { paged, type PageQuery } from "./dashboard.repository.ts";
import { listParam, type Params } from "./stats.repository.ts";

/** One hook decision; never raw tool input. `detail` (JSON of `AuditDetail`, null = not recorded) has paths and a redacted command at the owner's `logDetail` level. */
export interface AuditRow {
  /** Stable row id (the transcript line hash). */
  id: string;
  ts: string;
  session_id: string | null;
  agent_id: string | null;
  role: string;
  tool: string;
  cap: string | null;
  decision: string;
  rule: string;
  mode: string | null;
  detail: string | null;
}

export interface AuditFilter {
  /** Case-insensitive substring over role, tool, rule and, unless `searchDetail` is false, the detail (target and command). */
  q?: string;
  /** False in privacy mode: the stored detail is unmasked, so matching it would reveal what the page hides. Default true. */
  searchDetail?: boolean;
  since?: string;
  roles?: string[];
  decisions?: string[];
  tools?: string[];
  caps?: string[];
  /** Project folders as recorded in `detail.project`. */
  projects?: string[];
}

export interface AuditFacets { decision: FacetCount[]; role: FacetCount[]; capability: FacetCount[]; tool: FacetCount[]; project: FacetCount[] }
export type AuditPage = Page<AuditRow> & { facets: AuditFacets };
type Dim = "role" | "decision" | "cap" | "tool" | "project";

const IN = (col: string, param: string) => `($${param} IS NULL OR ${col} IN (SELECT value FROM json_each($${param})))`;
const FACET_LIMIT = 50;
const SUMMARY_LIMIT = 1000; // roles x decisions; bounded by the number of agents, never by row count
const COLS = "line_hash AS id, ts, session_id, agent_id, role, tool, cap, decision, rule, mode, detail";
const PROJECT = "json_extract(detail, '$.project')";

function where(skip?: Dim) {
  const on = (d: Dim, c: string, p: string) => (d === skip ? "1" : IN(c, p));
  return `ts >= $since AND ($q IS NULL OR instr(lower(role || ' ' || tool || ' ' || rule || ' ' || CASE WHEN $searchDetail THEN coalesce(detail, '') ELSE '' END), lower($q)) > 0)
    AND ${on("role", "role", "roles")} AND ${on("decision", "decision", "decisions")}
    AND ${on("cap", "cap", "caps")} AND ${on("tool", "tool", "tools")} AND ${on("project", PROJECT, "projects")}`;
}

function bind(f: AuditFilter): Params {
  return {
    since: f.since ?? "",
    q: f.q?.trim() || null,
    searchDetail: f.searchDetail === false ? 0 : 1,
    roles: listParam(f.roles),
    decisions: listParam(f.decisions),
    caps: listParam(f.caps),
    tools: listParam(f.tools),
    projects: listParam(f.projects),
  };
}

// A facet counts rows under every other filter but its own, so picking a value never hides its siblings.
function facet(db: Database, col: string, dim: Dim, params: Params): FacetCount[] {
  return db
    .query<FacetCount, Params>(
      `SELECT ${col} AS value, COUNT(*) AS count FROM policy_decisions WHERE ${where(dim)} AND ${col} IS NOT NULL
       GROUP BY ${col} ORDER BY count DESC, value LIMIT ${FACET_LIMIT}`,
    )
    .all(params);
}

/** Server-side page of audit rows (newest first) with facet counts for decision, role, capability and tool. */
export function auditPage(db: Database, f: AuditFilter, page: PageQuery): AuditPage {
  const params = bind(f);
  const p = paged<AuditRow>(
    db,
    page,
    `SELECT ${COLS} FROM policy_decisions WHERE ${where()} ORDER BY ts DESC, line_hash LIMIT $limit OFFSET $offset`,
    `SELECT COUNT(*) AS n FROM policy_decisions WHERE ${where()}`,
    params,
  );
  const facets = {
    decision: facet(db, "decision", "decision", params),
    role: facet(db, "role", "role", params),
    capability: facet(db, "cap", "cap", params),
    tool: facet(db, "tool", "tool", params),
    project: facet(db, PROJECT, "project", params),
  };
  return { ...p, facets };
}

export interface AskCount { role: string; cap: string; count: number }

/**
 * Ask decisions per role and capability since `since` (ISO), most first; feeds the policy-request watcher (v2.0.0: a
 * repeated ask is the cell the owner keeps answering). Rows without a capability (unknown tools) are left out: no cell
 * can be requested for them.
 */
export function askCounts(db: Database, since: string): AskCount[] {
  return db
    .query<AskCount, Params>(
      `SELECT role, cap, COUNT(*) AS count FROM policy_decisions
       WHERE decision = 'ask' AND ts >= $since AND cap IS NOT NULL
       GROUP BY role, cap ORDER BY count DESC, role, cap LIMIT ${SUMMARY_LIMIT}`,
    )
    .all({ since });
}

/** Decisions a manager's grant allowed (rule `delegated:*`) since `since` (ISO), one grouped query per role. */
export function delegatedUses(db: Database, since: string): Array<{ role: string; count: number }> {
  return db
    .query<{ role: string; count: number }, Params>(
      `SELECT role, COUNT(*) AS count FROM policy_decisions WHERE rule LIKE 'delegated:%' AND ts >= $since
       GROUP BY role ORDER BY role LIMIT ${SUMMARY_LIMIT}`,
    )
    .all({ since });
}