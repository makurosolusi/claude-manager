import type { Database, SQLQueryBindings } from "bun:sqlite";
import { basename } from "node:path";
import type { SpendSession } from "../budget/budget.sessions.ts";
import { SPEND_SQL } from "../db/budget.repository.ts";
import type { NeedItem } from "../needs/needs.types.ts";
import { cleanLine } from "../nodes/nodes.text.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { sweptRef } from "../tasks/tasks.finish.ts";
import { OPEN_STATUSES } from "../tasks/tasks.types.ts";
import type { SinceCost, SinceItem, SinceList, SinceView, Span } from "./since.types.ts";

// What happened in a span, from records only (docs/plans/improve-backbone.md §5): the task history, the helpers' runs, the "Needs you"
// list and the recorded prices. Private and hidden projects are left out of all of it, also of the counts and the cost.

export const SINCE_ITEMS_MAX = 20;
const TITLE_MAX = 200;
/** Less than a cent is not worth a line. */
const COST_MIN_USD = 0.01;
/** The usage records may be this much older than the last run before the cost is only "about". */
const BEHIND_MS = 5 * 60_000;
/** Later than every recorded time: the session of a manager that still runs it. */
const NO_END = "9999";
/** SQL: a history row the owner wrote, or the index of plan files (a ticked box is no finished work). */
const NOT_NEWS = "(h.by LIKE 'owner:%' OR h.by LIKE 'telegram:%' OR h.by = 'docs')";

export interface FactsDeps {
  db: Database;
  /** The usage database; null when it cannot be opened. */
  usage: () => Database | null;
  /** Whose spending counts (`managerSessions`). */
  sessions: () => readonly SpendSession[];
  isPrivate: (cwd: string) => boolean;
}

interface Row { id: number; parentId: number | null; title: string; cwd: string }
type Said = Omit<SinceView, "span" | "newNeeds">;

/** One plain line with secrets masked. */
export const plainTitle = (s: string): string => cleanLine(redactSecrets(cleanLine(s, Infinity)), TITLE_MAX);
const item = (r: Row): SinceItem => ({ taskId: r.id, title: plainTitle(r.title), project: basename(r.cwd) });
const listOf = (rows: readonly Row[]): SinceList => ({ count: rows.length, items: rows.slice(0, SINCE_ITEMS_MAX).map(item) });
const marks = OPEN_STATUSES.map(() => "?").join(",");

/** Tasks that got done in the span and still are; a step of one that is done too is part of it, not a line of its own. */
function finishedIn(d: FactsDeps, s: Span): Row[] {
  const rows = d.db.query<Row & { ref: string | null }, [number, number]>(`SELECT t.id, t.parent_id AS parentId, t.title, t.cwd, h.ref FROM task_history h JOIN tasks t ON t.id = h.task_id
    WHERE h.kind = 'status' AND h.new = 'done' AND t.status = 'done' AND h.at > ? AND h.at <= ? AND NOT ${NOT_NEWS} ORDER BY h.at, h.id`).all(s.from, s.to);
  const byId = new Map(rows.filter((r) => !sweptRef(r.ref) && !d.isPrivate(r.cwd)).map((r) => [r.id, r]));
  return [...byId.values()].filter((r) => r.parentId === null || !byId.has(r.parentId));
}

/** Open tasks that got blocked in the span and still are, or whose last run ended badly in it. One that waits on him is in "Needs you". */
function stuckIn(d: FactsDeps, s: Span): Row[] {
  const rows = d.db.query<Row, SQLQueryBindings[]>(`SELECT t.id, t.parent_id AS parentId, t.title, t.cwd FROM tasks t
    WHERE t.status IN (${marks}) AND COALESCE(t.assignee_name, '') != 'owner' AND NOT EXISTS (SELECT 1 FROM owner_questions q WHERE q.task_id = t.id AND q.state = 'open')
      AND ((t.status = 'blocked' AND EXISTS (SELECT 1 FROM task_history h WHERE h.kind = 'status' AND h.new = 'blocked' AND h.task_id = t.id AND h.at > ? AND h.at <= ? AND NOT ${NOT_NEWS}))
        OR EXISTS (SELECT 1 FROM task_runs r WHERE r.task_id = t.id AND r.outcome IN ('failed','stalled') AND r.ended_at > ? AND r.ended_at <= ?
          AND NOT EXISTS (SELECT 1 FROM task_runs later WHERE later.task_id = t.id AND later.started_at > r.started_at)))
    ORDER BY t.id`).all(...OPEN_STATUSES, s.from, s.to, s.from, s.to);
  return rows.filter((r) => !d.isPrivate(r.cwd));
}

/** What the managers' recorded requests of the span cost, per project folder: the sessions the budget counts, archived and deleted chats too. */
function costIn(d: FactsDeps, s: Span): SinceCost | null {
  const usage = d.usage();
  if (!usage) return null;
  const until = Object.fromEntries(d.sessions().map((x) => [x.id, x.until ?? NO_END]));
  const rows = usage.query<{ cwd: string | null; usd: number | null; unpriced: number; newest: string }, [string, string, string]>(`SELECT COALESCE(s.project_cwd, r.project_cwd) AS cwd, SUM(r.cost_usd) AS usd, SUM(r.cost_usd IS NULL) AS unpriced, MAX(r.ts) AS newest
    FROM json_each(?) m JOIN ${SPEND_SQL} r ON r.session_id = m.key AND r.ts <= m.value LEFT JOIN sessions s ON s.id = r.session_id WHERE r.ts > ? AND r.ts <= ? GROUP BY 1`).all(JSON.stringify(until), new Date(s.from).toISOString(), new Date(s.to).toISOString());
  const shown = rows.filter((r) => r.cwd === null || !d.isPrivate(r.cwd));
  const usd = shown.reduce((n, r) => n + (r.usd ?? 0), 0);
  if (usd < COST_MIN_USD) return null;
  const run = d.db.query<{ live: number; ended: number | null }, [number, number]>("SELECT COALESCE(SUM(ended_at IS NULL), 0) AS live, MAX(CASE WHEN ended_at <= ? THEN ended_at END) AS ended FROM task_runs WHERE ended_at IS NULL OR ended_at > ?").get(s.to, s.from)!;
  const newest = Math.max(...rows.map((r) => Date.parse(r.newest) || 0));
  const by = new Map<string, number>();
  for (const r of shown) by.set(r.cwd ? basename(r.cwd) : "Other", (by.get(r.cwd ? basename(r.cwd) : "Other") ?? 0) + (r.usd ?? 0));
  const items = [...by].map(([project, cost]) => ({ project, usd: cost })).filter((i) => i.usd >= COST_MIN_USD).sort((a, b) => b.usd - a.usd);
  return { usd, about: run.live > 0 || shown.some((r) => r.unpriced > 0) || (run.ended ?? 0) - newest > BEHIND_MS, items: items.slice(0, SINCE_ITEMS_MAX) };
}

/** Finished, stuck and cost. The cost never makes news alone. */
export function factsIn(d: FactsDeps, s: Span): Said {
  return { finished: listOf(finishedIn(d, s)), stuck: listOf(stuckIn(d, s)), cost: costIn(d, s) };
}

/** The items of "Needs you" outside private projects. `cwdOf`: the folder of a chat. */
export function openNeeds(d: Pick<FactsDeps, "db" | "isPrivate">, items: readonly NeedItem[], cwdOf: (managerId: string) => string | undefined): NeedItem[] {
  const taskCwd = (id: number) => d.db.query<{ cwd: string }, [number]>("SELECT cwd FROM tasks WHERE id = ?").get(id)?.cwd;
  return items.filter((i) => ![i.managerId ? cwdOf(i.managerId) : undefined, i.taskId === null ? undefined : taskCwd(i.taskId)].some((cwd) => cwd !== undefined && d.isPrivate(cwd)));
}
