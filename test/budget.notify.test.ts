import { describe, expect, test } from "bun:test";
import { evaluateBudget } from "../src/budget/budget.eval.ts";
import { smartDefaults, smartSettings } from "../src/config/config.smart.ts";
import { hostBudgetState } from "../src/commands/dashboard.budget.tick.ts";
import { HostBudget } from "../src/host/host.budget.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";

// test-only: Wed 2026-11-25 15:30 local.
const NOW = new Date(2026, 10, 25, 15, 30);
const TIERS = { basic: "b", work: "w", think: "t" }; // test-only
const spend = (today: number, perManager: Record<string, { today: number; week: number }> = {}) => ({ totalToday: today, totalWeek: today, perManager });

/** A host budget on a registry with one working manager `m1`; collects notices and stop calls. */
function host(now = () => NOW) {
  const notices: string[] = [];
  const calls: string[] = [];
  const rec = { id: "m1", pid: 1, status: "waiting" } as ManagerRecord;
  const reg = {
    list: () => [{ ...rec }], interrupt: async (id: string) => void calls.push(`interrupt ${id}`),
    stop: async (id: string) => (calls.push(`stop ${id}`), rec), quietChild: () => true,
    stopWhenQuiet: async (id: string) => (calls.push(`stop ${id}`), true), recordExit: () => rec,
  };
  const budget = new HostBudget({ reg, log: () => undefined, onEvent: () => undefined, writeModState: () => undefined, modBase: () => ({ routing: "auto", planGuard: true, tiers: TIERS }), now, notice: (code) => void notices.push(code) });
  return { budget, notices, calls };
}
const push = (b: HostBudget, s: ReturnType<typeof smartDefaults>, sp: ReturnType<typeof spend>) => b.apply(hostBudgetState(evaluateBudget(sp, s, NOW), s));

describe("budget default is notify only", () => {
  test("a fresh config never pauses, gates or interrupts at $1,000", async () => {
    const h = host();
    push(h.budget, smartDefaults(), spend(1000, { m1: { today: 1000, week: 1000 } }));
    await Bun.sleep(5);
    expect(h.budget.level("m1")).toBe("ok");
    expect(h.budget.paused(null)).toBe(false);
    expect(() => h.budget.gate("m1", "send")).not.toThrow();
    expect(() => h.budget.gate(null, "start")).not.toThrow();
    expect(h.calls).toEqual([]);
  });

  test("crossing the $20 guide gives one notice a day, not one per push", () => {
    const h = host();
    const s = smartDefaults();
    push(h.budget, s, spend(5));
    expect(h.notices).toEqual([]);
    push(h.budget, s, spend(21));
    push(h.budget, s, spend(40));
    expect(h.notices).toEqual(["budget-over-guide"]);
  });

  test("a new day notifies again", () => {
    let day = NOW;
    const h = host(() => day);
    const s = smartDefaults();
    push(h.budget, s, spend(25));
    day = new Date(2026, 10, 26, 9, 0);
    push(h.budget, s, spend(25));
    expect(h.notices).toHaveLength(2);
  });

  test("a saved budget.enabled: true still pauses and refuses", async () => {
    const h = host();
    const s = smartDefaults();
    s.budget.enabled = true;
    push(h.budget, s, spend(20, { m1: { today: 20, week: 20 } }));
    await Bun.sleep(5);
    expect(h.budget.paused("m1")).toBe(true);
    expect(() => h.budget.gate("m1", "send")).toThrow(/budget paused/);
    expect(h.calls).toEqual(["stop m1"]);
    expect(h.notices).toEqual([]);
  });

  test("a per-manager limit pauses nothing while the budget is off", async () => {
    const h = host();
    const s = smartDefaults();
    s.budget.perManager = { m1: { dailyUsd: 5 } };
    push(h.budget, s, spend(6, { m1: { today: 6, week: 6 } }));
    await Bun.sleep(5);
    expect(s.budget.enabled).toBe(false);
    expect(h.budget.paused("m1")).toBe(false);
    expect(() => h.budget.gate("m1", "send")).not.toThrow();
  });
});

describe("a saved choice keeps its meaning", () => {
  const resolved = (budget: unknown) => smartSettings({ smart: { budget } } as never, NOW).settings;
  const level = (budget: unknown) => evaluateBudget(spend(50, { m1: { today: 50, week: 50 } }), resolved(budget), NOW);

  test("(a) a saved enabled:false turns off every pause, per-manager limits included", () => {
    const st = level({ enabled: false, dailyUsd: 10, perManager: { m1: { dailyUsd: 1 } } });
    expect(st.level).toBe("ok");
    expect(st.perManager.m1?.level).toBe("ok");
  });

  test("(b) a saved dailyUsd or weeklyUsd without enabled is a limit that pauses", () => {
    expect(level({ dailyUsd: 10 }).level).toBe("runaway");
    expect(level({ weeklyUsd: 10 }).level).toBe("runaway");
  });

  test("(c) no enabled key and only a per-manager limit: it pauses, with no global daily limit added", () => {
    const st = evaluateBudget(spend(100, { m1: { today: 50, week: 50 }, m2: { today: 50, week: 50 } }), resolved({ perManager: { m1: { dailyUsd: 20 } } }), NOW);
    expect(st.perManager.m1?.level).toBe("runaway");
    expect(st.perManager.m2?.level).toBe("ok");
    expect(resolved({ perManager: { m1: { dailyUsd: 20 } } }).budget).toMatchObject({ enabled: true, dailyUsd: 0 });
    expect(st.limitTodayUsd).toBe(0);
  });

  test("(e) weekly only: pauses at the weekly limit, no $20 day; a saved daily limit or enabled:true keeps its own daily", () => {
    expect(resolved({ weeklyUsd: 100 }).budget).toMatchObject({ enabled: true, dailyUsd: 0, weeklyUsd: 100 });
    expect(evaluateBudget(spend(50), resolved({ weeklyUsd: 100 }), NOW).level).toBe("ok");
    expect(evaluateBudget({ totalToday: 50, totalWeek: 150, perManager: {} }, resolved({ weeklyUsd: 100 }), NOW).level).toBe("runaway");
    expect(resolved({ dailyUsd: 10 }).budget.dailyUsd).toBe(10);
    expect(resolved({ enabled: true, weeklyUsd: 100 }).budget.dailyUsd).toBe(20);
    expect(resolved({ enabled: false, perManager: { m1: { dailyUsd: 1 } } }).budget.enabled).toBe(false);
  });

  test("(d) the old derived keys in a saved config are ignored", () => {
    const b = resolved({ enabled: false, perManagerOff: true, dailyOff: true, dailySaved: true, dailyUsd: 10 }).budget;
    expect(b).toEqual({ enabled: false, dailyUsd: 10, perManager: {} });
  });
});
