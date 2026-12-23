import type { Database } from "bun:sqlite";
import type { Board } from "../board/board.types.ts";
import type { CostRefs, RequestCost } from "../board/journey.types.ts";

// What a request cost: the usage database prices every request to a model (requests.cost_usd); the host's board says which
// helpers and which of the chat's turns were the request's. Joined here, in the dashboard server, which holds the usage database.

/** `prompts.source` of a helper's report: the turn it starts carries the same request on. */
const REPORT = "task-notification";
/** After every timestamp. */
const OPEN_END = "9999";

/** The cost behind `r`, or undefined when it cannot be told: a helper or a turn without a recorded price is never left out of a sum in silence. */
export function requestCost(db: Database, r: CostRefs): RequestCost | undefined {
  const sessions = JSON.stringify(r.sessions);
  const helpers = db.query<{ usd: number | null; unpriced: number }, [string]>(`SELECT SUM(cost_usd) AS usd, SUM(cost_usd IS NULL) AS unpriced
    FROM requests WHERE agent_id IN (SELECT value FROM json_each(?)) GROUP BY agent_id`).all(JSON.stringify(r.agentIds));
  if (helpers.length < r.agentIds.length || helpers.some((h) => h.unpriced > 0)) return undefined;
  // When a turn took each message up: it may have waited for another to end. One no turn has taken up starts nothing.
  const taken = new Map(db.query<{ uuid: string; ts: string }, [string]>("SELECT uuid, ts FROM prompts WHERE uuid IN (SELECT value FROM json_each(?))")
    .all(JSON.stringify(r.messages.map((m) => m.uuid))).map((p) => [p.uuid, p.ts]));
  const starts = r.messages.flatMap((m) => (taken.has(m.uuid) ? [{ ts: taken.get(m.uuid)!, own: m.own }] : [])).sort((a, b) => (a.ts < b.ts ? -1 : 1));
  // The turn that closed the request still ran for it: it ends with the first prompt after that.
  const closed = (r.endedAt !== null && db.query<{ ts: string | null }, [string, string]>(`SELECT MIN(ts) AS ts FROM prompts
    WHERE session_id IN (SELECT value FROM json_each(?)) AND agent_id IS NULL AND ts > ?`).get(sessions, new Date(r.endedAt).toISOString())?.ts) || OPEN_END;
  const turns = db.query<{ usd: number | null; n: number; unpriced: number }, [string, string, string]>(`SELECT SUM(cost_usd) AS usd, COUNT(*) AS n, COALESCE(SUM(cost_usd IS NULL), 0) AS unpriced
    FROM requests WHERE session_id IN (SELECT value FROM json_each(?)) AND agent_id IS NULL AND ts >= ? AND ts < ?`);
  const said = db.query<{ n: number }, [string, string, string]>(`SELECT COUNT(*) AS n FROM prompts WHERE session_id IN (SELECT value FROM json_each(?)) AND agent_id IS NULL
    AND ts > ? AND ts < ? AND COALESCE(source, '') <> '${REPORT}'`);
  let usd = helpers.reduce((n, h) => n + (h.usd ?? 0), 0);
  let about = r.shared || r.messages.some((m) => m.own && !taken.has(m.uuid));
  let calls = 0;
  for (const [i, s] of starts.entries()) {
    const next = starts[i + 1]?.ts ?? OPEN_END;
    const to = next < closed ? next : closed;
    if (!s.own || to <= s.ts) continue;
    const sum = turns.get(sessions, s.ts, to)!;
    if (sum.unpriced > 0) return undefined;
    usd += sum.usd ?? 0;
    calls += sum.n;
    // Another prompt in between (his question, a "yes", a note) was answered by these turns as well.
    about ||= said.get(sessions, s.ts, to)!.n > 0;
  }
  return calls > 0 && usd > 0 ? { usd, helpers: r.helpers, about } : undefined;
}

/** `costRefs` replaced by the cost, or by nothing. */
function priced<T extends { costRefs?: CostRefs }>(db: Database, { costRefs, ...rest }: T): Omit<T, "costRefs"> & { cost?: RequestCost } {
  const cost = costRefs && requestCost(db, costRefs);
  return cost ? { ...rest, cost } : rest;
}

/** The board as the page gets it: what each request cost, in place of where that is recorded. */
export function withRequestCost(db: Database, b: Board): Board {
  return { ...b, ...(b.journeys ? { journeys: b.journeys.map((j) => priced(db, j)) } : {}), ...(b.fates ? { fates: b.fates.map((f) => priced(db, f)) } : {}) };
}
