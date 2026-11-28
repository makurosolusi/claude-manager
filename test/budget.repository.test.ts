import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spendBySessions, totalSpend } from "../src/db/budget.repository.ts";
import { openDb } from "../src/db/db.schema.ts";
import { useTempHome } from "./test.home.ts";

// test-only fixtures: synthetic rows, never real logs.
useTempHome();
const SINCE = "2026-11-10T00:00:00.000Z";
let db: Database;
let n = 0;
beforeEach(() => {
  db = openDb();
});
afterEach(() => db.close());

function req(o: { session: string; agent?: string; ts?: string; cost: number | null }) {
  db.run(
    `INSERT INTO requests (message_id, session_id, agent_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain)
     VALUES (?, ?, ?, ?, 'claude-opus-5-5', 1, 0, 0, 0, 1, 0, 0, ?, 'v', 0)`,
    [`m${n++}`, o.session, o.agent ?? null, o.ts ?? "2026-11-10T08:00:00.000Z", o.cost],
  );
}

describe("spendBySessions", () => {
  test("sums per session, includes subagent rows of the same session, zero for idle ids", () => {
    req({ session: "s1", cost: 1 });
    req({ session: "s1", agent: "a1", cost: 2 });
    req({ session: "s2", cost: 4 });
    req({ session: "s3", cost: 8 });
    expect(spendBySessions(db, ["s1", "s2", "idle"], SINCE)).toEqual({ s1: 3, s2: 4, idle: 0 });
  });

  test("window is inclusive at the start and excludes older rows", () => {
    req({ session: "s1", ts: "2026-11-09T23:59:59.999Z", cost: 100 });
    req({ session: "s1", ts: SINCE, cost: 1 });
    expect(spendBySessions(db, ["s1"], SINCE)).toEqual({ s1: 1 });
  });

  test("unpriced requests count as zero and an empty id list returns empty", () => {
    req({ session: "s1", cost: null });
    req({ session: "s1", cost: 0.5 });
    expect(spendBySessions(db, ["s1"], SINCE)).toEqual({ s1: 0.5 });
    expect(spendBySessions(db, [], SINCE)).toEqual({});
  });
});

describe("totalSpend", () => {
  test("sums every session in the window", () => {
    req({ session: "s1", cost: 1 });
    req({ session: "s2", agent: "a1", cost: 2 });
    req({ session: "s2", ts: "2026-11-01T00:00:00.000Z", cost: 50 });
    expect(totalSpend(db, SINCE)).toBe(3);
  });

  test("is 0 with no requests", () => {
    expect(totalSpend(db, SINCE)).toBe(0);
  });
});
