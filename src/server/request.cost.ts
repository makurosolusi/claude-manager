import type { Database } from "bun:sqlite";
import type { Board } from "../board/board.types.ts";
import type { CostRefs, MessageRef, RequestCost } from "../board/journey.types.ts";

// What a request cost: the usage database prices every request to a model (requests.cost_usd); the host's board says which
// helpers and which of the chat's turns were the request's. Joined here, in the dashboard server, which holds the usage database.

const iso = (ms: number) => new Date(ms).toISOString();
/** `prompts.source` of a helper's report: the turn it starts carries the same request on. */
const REPORT = "task-notification";

/** When the chat took a message up (it may have waited for a turn to end), else when it was sent. */
function takenAt(db: Database, m: MessageRef): { ts: string; known: boolean } {
  const row = db.query<{ ts: string }, [string]>("SELECT ts FROM prompts WHERE uuid = ?").get(m.uuid);
  return { ts: row?.ts ?? iso(m.at), known: !!row };
}

/** The cost behind `r`, or undefined when it cannot be told: a helper or a turn without a recorded price is never left out of a sum in silence. */
export function requestCost(db: Database, r: CostRefs): RequestCost | undefined {
  const sessions = JSON.stringify(r.sessions);
  const helpers = db.query<{ id: string; usd: number | null; unpriced: number }, [string]>(`SELECT agent_id AS id, SUM(cost_usd) AS usd, SUM(cost_usd IS NULL) AS unpriced
    FROM requests WHERE agent_id IN (SELECT value FROM json_each(?)) GROUP BY agent_id`).all(JSON.stringify(r.agentIds));
  if (helpers.length < r.agentIds.length || helpers.some((h) => h.unpriced > 0)) return undefined;
  const turn = db.query<{ usd: number | null; n: number; unpriced: number }, [string, string, string]>(`SELECT SUM(cost_usd) AS usd, COUNT(*) AS n, COALESCE(SUM(cost_usd IS NULL), 0) AS unpriced
    FROM requests WHERE session_id IN (SELECT value FROM json_each(?)) AND agent_id IS NULL AND ts >= ? AND ts < ?`);
  const said = db.query<{ n: number }, [string, string, string]>(`SELECT COUNT(*) AS n FROM prompts WHERE session_id IN (SELECT value FROM json_each(?)) AND agent_id IS NULL
    AND ts > ? AND ts < ? AND COALESCE(source, '') <> '${REPORT}'`);
  // The turn that closed the request still ran for it: it ends with the first prompt after that.
  const closed = r.endedAt === null ? null : db.query<{ ts: string | null }, [string, string]>(`SELECT MIN(ts) AS ts FROM prompts
    WHERE session_id IN (SELECT value FROM json_each(?)) AND agent_id IS NULL AND ts > ?`).get(sessions, iso(r.endedAt))?.ts ?? null;
  let usd = helpers.reduce((n, h) => n + (h.usd ?? 0), 0);
  let about = r.shared;
  let turns = 0;
  for (const t of r.turns) {
    const from = takenAt(db, t);
    const next = t.next && takenAt(db, t.next);
    const to = [next?.ts, closed, "9999"].filter((x): x is string => !!x).sort()[0]!;
    const sum = turn.get(sessions, from.ts, to)!;
    if (sum.unpriced > 0) return undefined;
    usd += sum.usd ?? 0;
    turns += sum.n;
    // Another prompt in between (his question, a "yes", a note) was answered by these turns as well.
    about ||= !from.known || next?.known === false || said.get(sessions, from.ts, to)!.n > 0;
  }
  return turns > 0 && usd > 0 ? { usd, helpers: r.helpers, about } : undefined;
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
