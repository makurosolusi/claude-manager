import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { weekWindowStart } from "../src/budget/budget.eval.ts";
import { budgetTick } from "../src/commands/dashboard.budget.tick.ts";
import { openDb } from "../src/db/db.schema.ts";
import { HostDownError } from "../src/host/host.client.ts";
import type { BudgetState, HostCall } from "../src/host/host.types.ts";
import { useTempHome } from "./test.home.ts";

// test-only fixtures: synthetic rows, never real logs.
useTempHome();
const NOW = new Date(2026, 10, 29, 15, 0); // local time
const local = (day: number, hour = 9) => new Date(2026, 10, day, hour).toISOString();
let db: Database;
let n = 0;
beforeEach(() => {
  db = openDb();
});
afterEach(() => db.close());

function req(session: string, ts: string, cost: number) {
  db.run(
    `INSERT INTO requests (message_id, session_id, agent_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain)
     VALUES (?, ?, NULL, ?, 'claude-opus-5-5', 1, 0, 0, 0, 1, 0, 0, ?, 'v', 0)`,
    [`m${n++}`, session, ts, cost],
  );
}

function run(o: { readOnly?: boolean; smart?: unknown; call?: (req: HostCall) => Promise<unknown>; ids?: string[] } = {}) {
  const calls: HostCall[] = [];
  const call = o.call ?? (async (r: HostCall) => (calls.push(r), { accepted: true }));
  const tick = budgetTick(db, o.readOnly ?? false, NOW, {
    call, managerIds: () => o.ids ?? ["m1", "fork"], loadConfig: async () => (o.smart === undefined ? {} : { smart: o.smart as never }),
  });
  return { tick, calls, state: () => (calls[0]!.args as { state: BudgetState }).state };
}

describe("budget tick", () => {
  test("pushes today's spend per manager (forks are their own record) and the evaluated levels", async () => {
    req("m1", local(29), 10);
    req("fork", local(29), 8);
    req("outside", local(29), 1); // the owner's own session: never counted
    req("m1", local(28), 50); // yesterday: weekly only
    const r = run({ smart: { budget: { enabled: true, dailyUsd: 20, perManager: { fork: { dailyUsd: 5 } } } } });
    expect(await r.tick).toBeNull();
    expect(r.calls.map((c) => c.verb)).toEqual(["budget.state"]);
    expect(r.state()).toMatchObject({
      level: "runaway", spentTodayUsd: 18, limitTodayUsd: 20,
      perManager: { m1: { level: "warn", spentTodayUsd: 10 }, fork: { level: "runaway", spentTodayUsd: 8, limitTodayUsd: 5 } },
    });
  });

  test("weekly limits use the 7 local days ending today", async () => {
    req("m1", local(22), 100); // 7 days ago: outside
    req("m1", local(23, 0), 9);
    const r = run({ smart: { budget: { enabled: true, dailyUsd: 20, weeklyUsd: 10, perManager: {} } } });
    await r.tick;
    expect(weekWindowStart(NOW)).toBe(new Date(2026, 10, 23).toISOString());
    expect(r.state()).toMatchObject({ level: "warn", spentTodayUsd: 0 });
  });

  test("budget off: level ok and the limit sent as 0 (no limit)", async () => {
    req("m1", local(29), 500);
    const r = run({ smart: { budget: { enabled: false, dailyUsd: 20, perManager: {} } } });
    await r.tick;
    expect(r.state()).toMatchObject({ level: "ok", limitTodayUsd: 0 });
  });

  test("owner-only spend never counts; manager spend (subagent rows keyed to the parent session) does", async () => {
    req("owner", local(29), 500);
    req("m1", local(29), 3);
    db.run("UPDATE requests SET agent_id = 'sub1' WHERE session_id = 'm1'"); // a worker's subagent row
    const r = run({ smart: { budget: { enabled: true, dailyUsd: 20, weeklyUsd: 100, perManager: {} } } });
    await r.tick;
    expect(r.state()).toMatchObject({ level: "ok", spentTodayUsd: 3, perManager: { m1: { spentTodayUsd: 3 } } });
  });

  test("ids with their own limit count even when absent from the host state", async () => {
    req("gone", local(29), 6);
    const r = run({ ids: [], smart: { budget: { enabled: true, dailyUsd: 20, perManager: { gone: { dailyUsd: 10 } } } } });
    await r.tick;
    expect(r.state()).toMatchObject({ spentTodayUsd: 6, perManager: { gone: { spentTodayUsd: 6 } } });
  });

  test("skipped read-only: no host call", async () => {
    const r = run({ readOnly: true });
    expect(await r.tick).toBeNull();
    expect(r.calls).toEqual([]);
  });

  test("a down host is skipped silently (it keeps its last state); other failures are one warning", async () => {
    const down = run({ call: async () => { throw new HostDownError("claude-manager host is not running"); } });
    expect(await down.tick).toBeNull();
    const refused = run({ call: async () => { throw new Error("state: level must be ok, warn, paused or runaway"); } });
    expect(await refused.tick).toBe("budget: state: level must be ok, warn, paused or runaway");
  });

  test("the default caller never starts the host: with no socket it is a silent skip", async () => {
    expect(await budgetTick(db, false, NOW, { managerIds: () => [], loadConfig: async () => ({}) })).toBeNull();
  });
});
