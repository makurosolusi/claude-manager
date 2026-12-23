import { afterEach, describe, expect, test } from "bun:test";
import { evaluateBudget } from "../src/budget/budget.eval.ts";
import { hostBudgetState } from "../src/commands/dashboard.budget.tick.ts";
import { runBudget } from "../src/commands/budget.command.ts";
import { configEtag } from "../src/config/config.apply.ts";
import { smartDefaults, smartSettings } from "../src/config/config.smart.ts";
import { configPath, loadConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { HostDownError } from "../src/host/host.client.ts";
import { readText } from "../src/install/install.target.ts";
import { putSmart } from "../src/server/smart.settings.api.ts";
import { HostBudget } from "../src/host/host.budget.ts";
import { FORGOTTEN_MAX, markForgotten, readForgotten } from "../src/host/host.forgotten.ts";
import type { HostCall, HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import { outsideSessions } from "../src/managers/outside.sessions.ts";
import type { LiveSession } from "../src/server/dashboard.types.ts";
import { createFeeds, type Ws } from "../src/server/managers.hub.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { makeServiceModule } from "../src/server/service.api.ts";
import { fakeDeps } from "./service.fake.ts";
import { useTempHome } from "./test.home.ts";

// test-only values
const ctx = useTempHome();
afterEach(() => setPrivacy(false));
const NOW = new Date(2026, 10, 25, 9, 0);

describe("the over-guide notice", () => {
  const setup = () => {
    const shown = new Set<string>();
    const reg = { list: () => [] as ManagerRecord[], interrupt: async () => {}, stop: async () => ({}) as ManagerRecord, quietChild: () => true, stopWhenQuiet: async () => true };
    const b = new HostBudget({ reg, log: () => {}, onEvent: () => {}, writeModState: () => {}, modBase: () => ({ routing: "auto", planGuard: true, tiers: { basic: "b", work: "w", think: "t" } }), now: () => NOW,
      notice: (c: string) => void shown.add(c), withdraw: (c: string) => void shown.delete(c) } as never);
    const push = (usd: number, over: object = {}) => {
      const s = smartDefaults();
      Object.assign(s.budget, over);
      b.apply(hostBudgetState(evaluateBudget({ totalToday: usd, totalWeek: usd, perManager: {} }, s, NOW), s));
    };
    return { shown, push };
  };
  test("is taken back once a budget pauses managers: 'Nothing was paused' would be wrong", () => {
    const { shown, push } = setup();
    push(25);
    expect([...shown]).toEqual(["budget-over-guide"]);
    push(25, { enabled: true });
    expect([...shown]).toEqual([]);
  });
  test("is taken back when the guide is raised above the spend", () => {
    const { shown, push } = setup();
    push(25);
    push(25, { dailyUsd: 50 });
    expect([...shown]).toEqual([]);
  });
});

describe("limits just saved reach the host at once, so a resume is not refused by the old ones", () => {
  test("budget set pushes them; with the host down the save still stands", async () => {
    const calls: HostCall[] = [];
    const out = () => {};
    await runBudget(["set", "--daily", "5"], { now: () => NOW, out, call: async (r) => void calls.push(r) });
    await runBudget(["set", "--off"], { now: () => NOW, out, call: async (r) => void calls.push(r) });
    expect(calls.map((c) => [c.verb, (c.args as { state: { limitTodayUsd: number } }).state.limitTodayUsd])).toEqual([["budget.state", 5], ["budget.state", 0]]);
    expect(await runBudget(["set", "--daily", "7"], { now: () => NOW, out, call: async () => { throw new HostDownError("down"); } })).toBe(0);
    expect(smartSettings(await loadConfig(), NOW).settings.budget.dailyUsd).toBe(7);
  });
  test("so does the budget form, once per save, and says whether the host took it", async () => {
    const calls: HostCall[] = [];
    const db = openDb();
    const put = async (body: unknown) => putSmart(new Request("http://x/", { method: "PUT", headers: { "if-match": configEtag(await readText(configPath())) } }), db, body, { now: () => NOW, call: async (r) => void calls.push(r) });
    expect(await (await put({ budget: { dailyUsd: 9 } })).json()).toMatchObject({ pushed: true });
    expect(calls.map((c) => c.verb)).toEqual(["budget.state"]);
    expect((await put({ planGuard: false })).status).toBe(200);
    expect(calls.map((c) => c.verb)).toEqual(["budget.state", "budget.state"]);
    db.close();
  });
});

describe("a forgotten manager", () => {
  const live = (last: string): LiveSession => ({ id: "s1", title: null, project_cwd: "/p", model: "m", last_ts: last, context_used: 0, context_window: 1, context_left_pct: 100, cost_usd: 0, main_agent: "manager" }) as LiveSession;
  const at = "2026-11-28T12:00:00.000Z";
  const rows = (last: string, agents: { sessionId: string }[] | null = []) => outsideSessions([live(last)], agents, [], Date.parse(at), [], { s1: at });
  test("is not listed as a manager in a terminal, with or without `claude agents`", () => {
    expect(rows("2026-11-28T11:59:00.000Z")).toEqual([]);
    expect(rows("2026-11-28T11:59:00.000Z", null)).toEqual([]);
  });
  test("comes back when it runs, or writes again", () => {
    expect(rows("2026-11-28T11:59:00.000Z", [{ sessionId: "s1" }])).toHaveLength(1);
    expect(rows("2026-11-28T12:01:00.000Z")).toHaveLength(1);
  });
  test("is remembered, newest first to stay", () => {
    expect(readForgotten()).toEqual({});
    markForgotten("old", new Date("2026-11-01T12:00:00.000Z"));
    for (let i = 0; i <= FORGOTTEN_MAX; i++) markForgotten(`s${i}`, new Date(at));
    const kept = readForgotten();
    expect(kept.old).toBeUndefined();
    expect(kept.s0).toBe(at); // past the 200, but the budget's week still counts what it spent
    expect(kept[`s${FORGOTTEN_MAX}`]).toBe(at);
    markForgotten("later", new Date("2026-12-28T12:00:00.000Z"));
    expect(Object.keys(readForgotten())).toHaveLength(FORGOTTEN_MAX);
  });
});

describe("privacy mode outside the GET routes", () => {
  test("socket frames carry no absolute path", () => {
    setPrivacy(true);
    const sent: string[] = [];
    const ws = { readyState: 1, send: (s: string) => void sent.push(s), getBufferedAmount: () => 0 } as unknown as Ws;
    const feeds = createFeeds();
    const manager = { id: "m", cwd: `${ctx.home}/app`, transcriptPath: `${ctx.home}/t.jsonl` };
    feeds.send(ws, { type: "status", managerId: "m", manager } as unknown as HostEvent);
    feeds.send(ws, { type: "approval", managerId: "m", approval: { input: { command: `cat ${ctx.home}/app/x` } } } as unknown as HostEvent);
    expect(sent.join()).not.toContain(ctx.home);
    expect(sent.join()).toContain("cat ~/app/x");
  });
  test("the service answer carries no absolute path", async () => {
    setPrivacy(true);
    const mod = makeServiceModule(() => fakeDeps().deps);
    const body = await (await mod.read(undefined as never, new URL("http://127.0.0.1/api/service")))!.text();
    expect(body).toContain("logPath");
    expect(body).not.toContain(ctx.home);
  });
});
