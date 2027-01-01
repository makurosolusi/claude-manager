import type { Database, SQLQueryBindings } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spendBySessions } from "../src/db/budget.repository.ts";
import { liveSessions, type LiveDbRow } from "../src/db/dashboard.repository.ts";
import { openDb } from "../src/db/db.schema.ts";
import { sessionSpend } from "../src/db/session.detail.repository.ts";
import { usedNames } from "../src/db/tools.repository.ts";
import { requestCost } from "../src/server/request.cost.ts";
import { useTempHome } from "./test.home.ts";

// test-only fixtures: synthetic rows, never real logs.
useTempHome();
let db: Database;
let n = 0;
beforeEach(() => {
  db = openDb();
});
afterEach(() => db.close());

const at = (second: number) => new Date(Date.UTC(2026, 10, 10, 0, 0, second)).toISOString();

const session = (id: string, last: string) => db.run("INSERT INTO sessions (id, title, project_cwd, main_agent, last_ts) VALUES (?, ?, '/w', NULL, ?)", [id, `t-${id}`, last]);

function req(o: { session: string; id?: string; agent?: string; ts?: string; cost?: number | null; input?: number; model?: string }) {
  db.run(
    `INSERT INTO requests (message_id, session_id, agent_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain)
     VALUES (?, ?, ?, ?, ?, ?, 2, 3, 4, 1, 0, 0, ?, 'v', 0)`,
    [o.id ?? `m${n++}`, o.session, o.agent ?? null, o.ts ?? at(1), o.model ?? "x", o.input ?? 1, o.cost === undefined ? 1 : o.cost],
  );
}

const forget = (id: string, sessionId: string, ts: string, cost: number) =>
  db.run("INSERT INTO forgotten_spend (message_id, session_id, ts, cost_usd) VALUES (?, ?, ?, ?)", [id, sessionId, ts, cost]);

const call = (name: string) => db.run("INSERT INTO tool_calls (tool_use_id, message_id, session_id, ts, name) VALUES (?, 'm', 's', ?, ?)", [`t${n++}`, at(1), name]);

const live = (limit = 10) => liveSessions(db, at(0), limit);

describe("liveSessions", () => {
  test("cost counts main and helper requests, context and max_context only the main ones", () => {
    session("s", at(9));
    req({ session: "s", ts: at(1), input: 100 });
    req({ session: "s", ts: at(2), input: 10, model: "last", cost: 2 });
    req({ session: "s", ts: at(3), input: 5000, agent: "a1", cost: 4 });
    expect(live()).toEqual([
      { id: "s", title: "t-s", project_cwd: "/w", main_agent: null, last_ts: at(9), model: "last", context_used: 19, max_context: 109, cost_usd: 7 },
    ]);
  });

  test("of two main requests with the same ts the larger message_id wins", () => {
    session("s", at(9));
    req({ session: "s", id: "b", input: 2, model: "b" });
    req({ session: "s", id: "a", input: 1, model: "a" });
    expect(live()[0]).toMatchObject({ model: "b", context_used: 11 });
  });

  test("a chat with only helper requests, or none, is not listed", () => {
    session("helpers", at(9));
    session("empty", at(8));
    req({ session: "helpers", agent: "a1" });
    expect(live()).toEqual([]);
  });

  test("unpriced requests count as zero, all unpriced gives 0", () => {
    session("some", at(9));
    session("none", at(8));
    req({ session: "some", cost: null });
    req({ session: "some", cost: 0.5 });
    req({ session: "none", cost: null });
    expect(live().map((r) => [r.id, r.cost_usd])).toEqual([["some", 0.5], ["none", 0]]);
  });

  test("more recent chats than the limit gives the newest, newest first; older than the cutoff none", () => {
    for (const [id, last] of [["b", at(2)], ["c", at(3)], ["a", at(1)], ["old", "2026-01-01T00:00:00.000Z"]] as const) {
      session(id, last);
      req({ session: id });
    }
    expect(live(2).map((r) => r.id)).toEqual(["c", "b"]);
    expect(live().map((r) => r.id)).toEqual(["c", "b", "a"]);
  });
});

describe("spendBySessions", () => {
  test("since and until are inclusive, and until bounds only its own id", () => {
    for (const id of ["s1", "s2"]) {
      for (const s of [1, 2, 3, 4]) req({ session: id, ts: at(s), cost: 10 ** (s - 1) });
    }
    expect(spendBySessions(db, ["s1", "s2"], at(2), { s1: at(3) })).toEqual({ s1: 110, s2: 1110 });
  });

  test("a deleted chat is read from forgotten_spend, a restored request is counted once", () => {
    forget("gone1", "gone", at(2), 3);
    forget("gone2", "gone", at(5), 100);
    req({ session: "back", id: "r1", ts: at(2), cost: 7 });
    forget("r1", "back", at(2), 7);
    expect(spendBySessions(db, ["gone", "back", "unknown"], at(1), { gone: at(4) })).toEqual({ gone: 3, back: 7, unknown: 0 });
  });

  test("an empty list gives {} and an id given twice is counted once", () => {
    req({ session: "s1", cost: 2 });
    expect(spendBySessions(db, [], at(0))).toEqual({});
    expect(spendBySessions(db, ["s1", "s1"], at(0))).toEqual({ s1: 2 });
  });
});

describe("usedNames", () => {
  test("nothing recorded gives no names", () => {
    expect(usedNames(db)).toEqual([]);
  });

  test("many calls of few names give each once, sorted", () => {
    for (let i = 0; i < 200; i++) call(["Read", "Bash", "", "mcp__a__b"][i % 4]!);
    expect(usedNames(db)).toEqual(["", "Bash", "Read", "mcp__a__b"]);
  });
});

// The queries as they were before the indexes of db.schema.ts, kept as the reference.
const OLD_CONTEXT = "r.input + r.cache_read + r.cache_5m + r.cache_1h";
const OLD_LIVE = `WITH recent AS (
    SELECT id, title, project_cwd, main_agent, last_ts FROM sessions WHERE last_ts >= $cutoff ORDER BY last_ts DESC LIMIT $limit
  ), main AS (
    SELECT r.session_id, r.model, ${OLD_CONTEXT} AS used, MAX(${OLD_CONTEXT}) OVER (PARTITION BY r.session_id) AS max_used,
      ROW_NUMBER() OVER (PARTITION BY r.session_id ORDER BY r.ts DESC, r.message_id DESC) AS rn
    FROM requests r JOIN recent ON recent.id = r.session_id WHERE r.agent_id IS NULL
  ), cost AS (
    SELECT r.session_id, COALESCE(SUM(r.cost_usd), 0) AS cost_usd FROM requests r JOIN recent ON recent.id = r.session_id
    GROUP BY r.session_id
  )
SELECT recent.id, recent.title, recent.project_cwd, recent.main_agent, recent.last_ts, main.model, main.used AS context_used,
  main.max_used AS max_context, cost.cost_usd
FROM recent JOIN main ON main.session_id = recent.id AND main.rn = 1 JOIN cost ON cost.session_id = recent.id
ORDER BY recent.last_ts DESC`;
const OLD_SPEND = `SELECT r.session_id AS id, COALESCE(SUM(r.cost_usd), 0) AS usd FROM (SELECT r.session_id, r.ts, r.cost_usd, NULL AS project_cwd FROM requests r
  UNION ALL SELECT f.session_id, f.ts, f.cost_usd, f.project_cwd FROM forgotten_spend f WHERE NOT EXISTS (SELECT 1 FROM requests q WHERE q.message_id = f.message_id)) r
  LEFT JOIN json_each($until) u ON u.key = r.session_id
  WHERE r.session_id IN (SELECT value FROM json_each($ids)) AND r.ts >= $since AND (u.value IS NULL OR r.ts <= u.value) GROUP BY r.session_id`;

test("on a few hundred seeded random rows the three give what the old queries gave", () => {
  let seed = 753;
  const rnd = (below: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % below;
  };
  const ids = Array.from({ length: 12 }, (_, i) => `s${i}`);
  ids.forEach((id, i) => session(id, at(100 + ((i * 7) % 12))));
  for (let i = 0; i < 500; i++) {
    // s10 has only helper requests and s11 none; few timestamps, so ties are common.
    const s = ids[rnd(11)]!;
    const id = `r${rnd(1_000_000)}-${i}`;
    const ts = at(rnd(40));
    const cost = rnd(5) === 0 || s === "s9" ? null : rnd(100_000) / 7000;
    req({ session: s, id, ts, cost, input: rnd(10_000), model: `m${rnd(3)}`, agent: s === "s10" || rnd(3) === 0 ? "a" : undefined });
    if (rnd(8) === 0) forget(id, s, ts, rnd(100) / 3);
    if (rnd(8) === 0) forget(`f${i}`, ids[rnd(12)]!, at(rnd(40)), rnd(100) / 3);
    call(`tool${rnd(9)}`);
  }

  for (const limit of [3, 50]) {
    const old = db.query<LiveDbRow, { cutoff: string; limit: number }>(OLD_LIVE).all({ cutoff: at(101), limit });
    const now = liveSessions(db, at(101), limit);
    expect(now).toHaveLength(old.length);
    now.forEach((row, i) => {
      const { cost_usd, ...rest } = row;
      const { cost_usd: oldCost, ...oldRest } = old[i]!;
      expect(rest).toEqual(oldRest);
      expect(cost_usd).toBeCloseTo(oldCost, 8);
    });
  }

  const asked = [...ids, "unknown", "s1"];
  const until = { s1: at(20), s3: at(5), s11: at(30) };
  for (const since of [at(0), at(17)]) {
    const old = db.query<{ id: string; usd: number }, { ids: string; since: string; until: string }>(OLD_SPEND).all({ ids: JSON.stringify(asked), since, until: JSON.stringify(until) });
    const expected: Record<string, number> = { ...Object.fromEntries(asked.map((id) => [id, 0])), ...Object.fromEntries(old.map((r) => [r.id, r.usd])) };
    const now = spendBySessions(db, asked, since, until);
    expect(Object.keys(now).sort()).toEqual(Object.keys(expected).sort());
    for (const id of asked) expect(now[id]).toBeCloseTo(expected[id]!, 8);
  }

  expect(usedNames(db)).toEqual(db.query<{ name: string }, []>("SELECT DISTINCT name FROM tool_calls").all().map((r) => r.name).sort());
});

test("none of the three scans requests or tool_calls", () => {
  const asked: string[] = [];
  const query = db.query.bind(db);
  db.query = ((sql: string) => {
    asked.push(sql);
    return query(sql);
  }) as typeof db.query;
  liveSessions(db, at(0), 10);
  spendBySessions(db, ["s"], at(0));
  usedNames(db);
  db.query = query;
  const binds: SQLQueryBindings[] = [{ cutoff: at(0), limit: 10 }, { ids: "[]", since: at(0), until: "{}" }, {}];
  const plans = asked.map((sql, i) => query<{ detail: string }, [SQLQueryBindings]>(`EXPLAIN QUERY PLAN ${sql}`).all(binds[i]!).map((r) => r.detail).join("\n"));

  expect(plans).toHaveLength(3);
  // r, m, q, f and t are the aliases of the stored tables; a SCAN of one is allowed only over a covering index.
  for (const plan of plans) expect(plan).not.toMatch(/^SCAN (r|m|q|f|t|requests|tool_calls|forgotten_spend)\b(?!.*COVERING INDEX)/m);
  for (const index of ["requests_session_cost", "requests_context", "requests_main_cost"]) expect(plans[0]).toContain(index);
  expect(plans[1]).toContain("COVERING INDEX requests_session_cost");
  expect(plans[2]).toContain("COVERING INDEX tool_calls_name");
  if (process.env.SHOW_PLANS) console.log(plans.join("\n---\n"));
});

test("a request's turns and a team's helpers each read their own index", () => {
  const asked: string[] = [];
  const query = db.query.bind(db);
  db.query = ((sql: string) => {
    asked.push(sql);
    return query(sql);
  }) as typeof db.query;
  requestCost(db, { sessions: ["s"], agentIds: [], messages: [], endedAt: null, helpers: 0, shared: false });
  sessionSpend(db, "s");
  db.query = query;
  const plan = (part: string, ...binds: SQLQueryBindings[]) =>
    query<{ detail: string }, SQLQueryBindings[]>(`EXPLAIN QUERY PLAN ${asked.find((sql) => sql.includes(part))!}`).all(...binds).map((r) => r.detail).join("\n");

  expect(plan("AND ts >= ? AND ts < ?", "[]", at(0), at(1))).toContain("INDEX requests_main_cost");
  expect(plan("a.agent_type AS type", { id: "s" })).toContain("COVERING INDEX requests_agent_cost");
});
