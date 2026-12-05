import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { dayStart } from "../budget/budget.eval.ts";
import { CliError } from "../cli.error.ts";
import { gitRoot } from "../claude/claude.paths.ts";
import { parseSince } from "../commands/stats.command.ts";
import { type GroupBy, type StatsFilter, totals, type Totals, usageBy, type UsageRow } from "../db/stats.repository.ts";
import { sync } from "../ingest/ingest.service.ts";

/** What `--by` takes; "agent" is the role dimension of the dashboard. */
export const USAGE_BY = ["project", "agent", "model", "day", "session"] as const;
export type UsageBy = (typeof USAGE_BY)[number];
export const USAGE_ESTIMATE = "Estimate at API list prices, not your bill; a subscription is not billed this way.";
const DEFAULT_SINCE = "30d";
const TOP = 5;
const DIM: Record<UsageBy, GroupBy> = { project: "project", agent: "role", model: "model", day: "day", session: "session" };

export interface UsageQuery { project?: string; allProjects?: boolean; session?: string; agent?: string; model?: string; since?: string; by?: string; limit?: number }
export interface UsageReport {
  ok: true;
  scope: { since: string; project: string | null; session: string | null; agent: string | null; model: string | null };
  /** The session directories counted: the project's folder and everything under it (worktrees too). */
  projects: string[] | null;
  total: Totals;
  by: UsageBy;
  rows: UsageRow[];
  /** Most expensive first; dimensions the filter already fixes are left out. */
  top: Partial<Record<Exclude<UsageBy, "day">, UsageRow[]>>;
  estimate: string;
  freshness: { syncedAt: string | null; lastRequestAt: string | null; syncError: string | null };
}

const EXIT_USAGE = 2;
const SYNTAX = "Usage: claude-manager usage [--project <dir>] [--since <7d|24h|today|date>] [--by project|agent|model|day|session] [--json]";

/** Recorded session directories that are `root` or under it (Windows folders also nest with `\\`). */
const UNDER = (sep: string) => `substr(project_cwd, 1, length($root) + 1) = $root || '${sep}'`;
const CWDS_UNDER_SQL = `SELECT DISTINCT project_cwd AS cwd FROM sessions WHERE project_cwd = $root OR ${UNDER("/")}${process.platform === "win32" ? ` OR ${UNDER("\\")}` : ""}`;
const cwdsUnder = (db: Database, root: string): string[] => db.query<{ cwd: string }, { root: string }>(CWDS_UNDER_SQL).all({ root }).map((r) => r.cwd);

/** The full id of a session given by it or a unique start of it. */
export function sessionId(db: Database, given: string): string {
  const ids = db.query<{ id: string }, { p: string }>("SELECT id FROM sessions WHERE substr(id, 1, length($p)) = $p LIMIT 2").all({ p: given });
  if (ids.some((r) => r.id === given)) return given;
  if (ids.length === 1) return ids[0]!.id;
  throw new CliError(`${ids.length ? `more than one session starts with "${given}"` : `no session "${given}"`}; see: claude-manager sessions list`, 1, "not_found");
}

/** Totals, rows and top consumers from the same functions the dashboard uses, after a sync of new transcript lines. */
export async function usageReport(db: Database, q: UsageQuery, o: { now?: Date; cwd?: string; sync?: typeof sync } = {}): Promise<UsageReport> {
  const now = o.now ?? new Date();
  const by = (q.by ?? "model") as UsageBy;
  if (!USAGE_BY.includes(by)) throw new CliError(`invalid --by "${q.by}": use ${USAGE_BY.join(", ")}\n${SYNTAX}`, EXIT_USAGE);
  const limit = q.limit ?? 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new CliError(`invalid --limit: use 1 to 1000\n${SYNTAX}`, EXIT_USAGE);
  let since: string;
  try {
    since = q.since === "today" ? dayStart(now) : parseSince(q.since ?? DEFAULT_SINCE, now.getTime());
  } catch (err) {
    throw new CliError(`${(err as Error).message}\n${SYNTAX}`, EXIT_USAGE);
  }
  if (q.project !== undefined && q.allProjects) throw new CliError(`--project and --all-projects conflict\n${SYNTAX}`, EXIT_USAGE);

  let syncError: string | null = null;
  try {
    await (o.sync ?? sync)(db);
  } catch (err) {
    syncError = err instanceof Error ? err.message : String(err); // old data still answers; the report says it is old
  }
  const session = q.session === undefined ? undefined : sessionId(db, q.session);
  // A session names its own project, so only an explicit --project narrows it further.
  const wantsProject = !q.allProjects && (q.project !== undefined || session === undefined);
  const given = resolve(q.project ?? o.cwd ?? process.cwd());
  const root = wantsProject ? (existsSync(given) && q.project === undefined ? gitRoot(given) : given) : null;
  const projects = root === null ? null : cwdsUnder(db, root);
  const f: StatsFilter = {
    since, ...(projects ? { projects: projects.length ? projects : [root!] } : {}),
    ...(session ? { session } : {}), ...(q.model ? { model: q.model } : {}), ...(q.agent ? { role: q.agent } : {}),
  };
  const top: UsageReport["top"] = {};
  for (const dim of ["project", "agent", "model", "session"] as const) {
    if (dim === "project" ? projects?.length === 1 || session : dim === "session" ? session : dim === "agent" ? q.agent : q.model) continue;
    top[dim] = usageBy(db, DIM[dim], f, TOP);
  }
  return {
    ok: true,
    scope: { since, project: root, session: session ?? null, agent: q.agent ?? null, model: q.model ?? null },
    projects, total: totals(db, f), by, rows: usageBy(db, DIM[by], f, limit), top, estimate: USAGE_ESTIMATE,
    freshness: { syncedAt: syncError ? null : now.toISOString(), lastRequestAt: lastRequest(db, f), syncError },
  };
}

/** Newest request in the window, so the reader sees how recent the data is. */
function lastRequest(db: Database, f: StatsFilter): string | null {
  const day = usageBy(db, "day", f, 1)[0];
  if (!day) return null;
  const ids = usageBy(db, "session", f, 1000).map((r) => r.key);
  // ponytail: the newest request of the sessions in scope, not of the exact model/agent filter; add a MAX(ts) query there if that matters.
  return db.query<{ ts: string | null }, { ids: string }>("SELECT MAX(ts) AS ts FROM requests WHERE session_id IN (SELECT value FROM json_each($ids))").get({ ids: JSON.stringify(ids) })!.ts;
}
