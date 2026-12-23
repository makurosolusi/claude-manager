// T-1053 (#395): money a manager chat spent stays in today's and the week's total, whatever happened to the chat since; the owner's own
// claude sessions never get in. Seen by a tester: "today $4.66" became "$2.97" when a chat was archived.
import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { budgetSpend, budgetStateOf, budgetTick } from "../src/commands/dashboard.budget.tick.ts";
import { smartSettings } from "../src/config/config.smart.ts";
import { archiveSessions, forgetSessions } from "../src/db/sessions.archive.repository.ts";
import { openDb } from "../src/db/db.schema.ts";
import { HostDownError } from "../src/host/host.client.ts";
import { FORGOTTEN_MAX, markForgotten } from "../src/host/host.forgotten.ts";
import { saveState } from "../src/host/host.state.ts";
import type { BudgetState, HostCall, ManagerRecord } from "../src/host/host.types.ts";
import { applyEvent } from "../src/host/manager.spawn.ts";
import type { LiveChild } from "../src/host/manager.types.ts";
import { managerSessions } from "../src/budget/budget.sessions.ts";
import { factsIn } from "../src/since/since.facts.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { projectIn, regs, setup } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const NOW = new Date(2026, 10, 29, 15, 0); // test-only: local time
const at = (day: number, hour = 9) => new Date(2026, 10, day, hour);
let db: Database;
let n = 0;
beforeEach(() => { db = openDb(); });
afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
  db.close();
});

function spend(session: string, when: Date, usd: number, id = `m${n++}`) {
  db.run("INSERT OR IGNORE INTO sessions (id, project_cwd, last_ts) VALUES (?, '/work/app', ?)", [session, when.toISOString()]);
  db.run(
    `INSERT INTO requests (message_id, session_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain)
     VALUES (?, ?, ?, 'claude-opus-5-5', 1, 0, 0, 0, 1, 0, 0, ?, 'v', 0)`,
    [id, session, when.toISOString(), usd],
  );
}
const listed = (...recs: Partial<ManagerRecord>[]) => saveState({ version: 1, managers: recs as ManagerRecord[], pins: {} });
const totals = () => { const s = budgetSpend(db, managerSessions().flatMap((x) => (x.manager === x.id ? [x.id] : [])), NOW); return [s.totalToday, s.totalWeek]; };
const settings = (budget: object) => smartSettings({ smart: { budget } } as never, NOW).settings;

describe("a chat that spent money counts, wherever it is now", () => {
  test("archived: today and the week keep it; a chat archived before the week began adds nothing", () => {
    listed({ id: "open" });
    spend("open", at(29), 2);
    spend("gone", at(29), 3);
    spend("gone", at(27), 4);
    markForgotten("gone", at(29, 10));
    spend("ancient", at(10), 50);
    markForgotten("ancient", at(10, 10));
    expect(totals()).toEqual([5, 9]);
  });

  test("archived for real by the host, also with more than 200 chats let go in one week", async () => {
    const s = setup();
    s.clock.t = NOW.getTime();
    const rec = await s.reg.start({ cwd: projectIn(home.home) });
    spend(rec.id, at(29, 14), 1.5);
    await s.reg.forget(rec.id);
    for (let i = 0; i <= FORGOTTEN_MAX; i++) markForgotten(`job-${i}`, NOW);
    listed();
    expect(totals()).toEqual([1.5, 1.5]);
  });

  test("deleted for good: its rows are gone, its cost stays; restored and read again it is not counted twice", () => {
    listed({ id: "open" });
    spend("gone", at(29), 3, "same");
    markForgotten("gone", at(29, 10));
    archiveSessions(db, ["gone"], at(29, 11));
    forgetSessions(db, ["gone"], false, at(29, 11));
    expect(db.query("SELECT COUNT(*) AS n FROM requests").get()).toEqual({ n: 0 });
    expect(totals()).toEqual([3, 3]);
    spend("gone", at(29), 3, "same");
    expect(totals()).toEqual([3, 3]);
  });

  test("the session a /clear left counts for the same chat and its own limit; so does the one it runs now", () => {
    const rec = { id: "m1", cwd: "/work/app", restarts: [] } as unknown as ManagerRecord;
    const live = { agents: new Set(), child: {} } as unknown as LiveChild;
    applyEvent(rec, live, { type: "meta", sessionId: "s2", model: "m", toolsCount: 0, capabilities: [], cwd: "/", unknown: 0 }, at(29, 10), { log: () => {}, find: () => null });
    applyEvent(rec, live, { type: "meta", sessionId: "s3", model: "m", toolsCount: 0, capabilities: [], cwd: "/", unknown: 0 }, at(29, 12), { log: () => {}, find: () => null });
    listed(rec);
    spend("m1", at(29, 9), 1);
    spend("s2", at(29, 11), 2);
    spend("s3", at(29, 13), 4);
    const state = budgetStateOf(db, settings({ enabled: true, dailyUsd: 100, perManager: { m1: { dailyUsd: 5 } } }), NOW);
    expect(state).toMatchObject({ spentTodayUsd: 7, perManager: { m1: { spentTodayUsd: 7, level: "paused" } } });
  });

  test("a hand-over: the old chat archived, the new one listed, both counted", () => {
    listed({ id: "new", continuedFrom: { session: "old" } });
    spend("old", at(29), 1.69);
    spend("new", at(29, 11), 2.97);
    markForgotten("old", at(29, 10));
    expect(totals()[0]).toBeCloseTo(4.66);
  });
});

test("the owner's own claude never counts, nor what he spends in an archived chat he continues himself", () => {
  listed({ id: "open" });
  spend("his-own", at(29), 40);
  spend("gone", at(29, 9), 1);
  markForgotten("gone", at(29, 10));
  spend("gone", at(29, 11), 30); // he resumed it in his own terminal
  expect(totals()).toEqual([1, 1]);
});

test("the limit holds with the spending of an archived chat, and the archive cannot lift a pause", async () => {
  listed({ id: "open" });
  spend("gone", at(29), 9);
  spend("open", at(29), 2);
  markForgotten("gone", at(29, 10));
  const calls: HostCall[] = [];
  expect(await budgetTick(db, false, NOW, { call: async (r) => { calls.push(r); }, loadConfig: async () => ({ smart: { budget: { enabled: true, dailyUsd: 10, perManager: {} } } }) as never })).toBeNull();
  expect((calls[0]!.args as { state: BudgetState }).state).toMatchObject({ spentTodayUsd: 11, level: "paused" });
});

test("with the host down the total is the same, read from its files", async () => {
  listed({ id: "open" });
  spend("gone", at(29), 3);
  markForgotten("gone", at(29, 10));
  expect(await budgetTick(db, false, NOW, { call: async () => { throw new HostDownError("down"); }, loadConfig: async () => ({}) })).toBeNull();
  expect(totals()).toEqual([3, 3]);
});

test("\"Since you left\" and the morning summary add up the same sessions as the budget", () => {
  listed({ id: "open" });
  spend("open", at(29), 2);
  spend("gone", at(29), 3);
  markForgotten("gone", at(29, 10));
  spend("deleted", at(29), 4);
  markForgotten("deleted", at(29, 10));
  archiveSessions(db, ["deleted"], at(29, 11));
  forgetSessions(db, ["deleted"], false, at(29, 11));
  spend("his-own", at(29), 40);
  const tasks = openTasksDb(join(home.home, "tasks.db"));
  const cost = factsIn({ db: tasks, usage: () => db, isPrivate: () => false, sessions: managerSessions }, { from: at(29, 0).getTime(), to: NOW.getTime() }).cost;
  expect(cost).toMatchObject({ usd: totals()[0], items: [{ project: "app", usd: 9 }] });
  const hidden = factsIn({ db: tasks, usage: () => db, isPrivate: (c) => c === "/work/app", sessions: managerSessions }, { from: at(29, 0).getTime(), to: NOW.getTime() }).cost;
  expect(hidden).toBeNull(); // a private project stays out, also after its chat is deleted
});
