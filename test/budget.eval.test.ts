import { describe, expect, test } from "bun:test";
import { dayStart, evaluateBudget, levelOf, weekWindowStart, type BudgetSpend } from "../src/budget/budget.eval.ts";
import { smartDefaults, type SmartSettings } from "../src/config/config.smart.ts";

// test-only: Wed 2026-11-25 15:30 local.
const NOW = new Date(2026, 10, 25, 15, 30);
const spend = (o: Partial<BudgetSpend> = {}): BudgetSpend => ({ totalToday: 0, totalWeek: 0, perManager: {}, ...o });
const settings = (f?: (s: SmartSettings) => void): SmartSettings => {
  const s = smartDefaults();
  s.budget.enabled = true; // the default is notify-only
  s.budget.dailyUsd = 10;
  f?.(s);
  return s;
};

describe("levelOf boundaries", () => {
  test("ok below 1.0, paused at 1.0, runaway at 1.5", () => {
    expect(levelOf(8, 10)).toBe("ok");
    expect(levelOf(9.99, 10)).toBe("ok");
    expect(levelOf(10, 10)).toBe("paused");
    expect(levelOf(14.99, 10)).toBe("paused");
    expect(levelOf(15, 10)).toBe("runaway");
  });
  test("no limit is ok", () => {
    expect(levelOf(999, undefined)).toBe("ok");
    expect(levelOf(999, 0)).toBe("ok");
  });
});

describe("evaluateBudget", () => {
  test("global daily limit sets the level and the reported numbers", () => {
    const st = evaluateBudget(spend({ totalToday: 8 }), settings(), NOW);
    expect(st).toMatchObject({ level: "ok", spentTodayUsd: 8, limitTodayUsd: 10, at: NOW.toISOString() });
  });

  test("global weekly limit applies too", () => {
    const st = evaluateBudget(spend({ totalToday: 1, totalWeek: 50 }), settings((s) => (s.budget.weeklyUsd = 50)), NOW);
    expect(st.level).toBe("paused");
  });

  test("day and week both over: the state says the week is used up too", () => {
    const st = evaluateBudget(spend({ totalToday: 25, totalWeek: 50 }), settings((s) => { s.budget.dailyUsd = 20; s.budget.weeklyUsd = 50; }), NOW);
    expect(st.weekUsedUp).toBe(true);
  });

  test("only the day over: nothing is said about the week", () => {
    const st = evaluateBudget(spend({ totalToday: 25, totalWeek: 25 }), settings((s) => { s.budget.dailyUsd = 20; s.budget.weeklyUsd = 50; }), NOW);
    expect(st.level).toBe("paused");
    expect(st).not.toHaveProperty("weekUsedUp");
  });

  test("a per-manager limit trips alone while the global one is fine", () => {
    const s = settings((x) => (x.budget.perManager = { m1: { dailyUsd: 2 }, m2: {} }));
    const st = evaluateBudget(spend({ totalToday: 3, perManager: { m1: { today: 3, week: 3 }, m2: { today: 0, week: 0 } } }), s, NOW);
    expect(st.level).toBe("runaway");
    expect(st.perManager.m1).toEqual({ level: "runaway", spentTodayUsd: 3, limitTodayUsd: 2 });
    expect(st.perManager.m2).toEqual({ level: "ok", spentTodayUsd: 0 });
  });

  test("per-manager weekly limit", () => {
    const s = settings((x) => (x.budget.perManager = { m1: { weeklyUsd: 10 } }));
    const st = evaluateBudget(spend({ perManager: { m1: { today: 0, week: 10 } } }), s, NOW);
    expect(st.perManager.m1?.level).toBe("paused");
    expect(st.level).toBe("paused");
  });

  test("the global level applies to every manager and the worst level wins", () => {
    const s = settings((x) => (x.budget.perManager = { m1: { dailyUsd: 100 } }));
    const st = evaluateBudget(spend({ totalToday: 12, perManager: { m1: { today: 1, week: 1 } } }), s, NOW);
    expect(st.perManager.m1?.level).toBe("paused");
    expect(st.level).toBe("paused");
  });

  test("override raises today's global and per-manager limits when dated today", () => {
    const s = settings((x) => {
      x.budget.perManager = { m1: { dailyUsd: 2 } };
      x.budgetOverride = { date: "2026-11-25", extraUsd: 5 };
    });
    const st = evaluateBudget(spend({ totalToday: 10, perManager: { m1: { today: 2, week: 2 } } }), s, NOW);
    expect(st.limitTodayUsd).toBe(15);
    expect(st.perManager.m1?.limitTodayUsd).toBe(7);
    expect(st.level).toBe("ok");
  });

  test("override is ignored on another day", () => {
    const s = settings((x) => (x.budgetOverride = { date: "2026-11-24", extraUsd: 5 }));
    const st = evaluateBudget(spend({ totalToday: 10 }), s, NOW);
    expect(st.limitTodayUsd).toBe(10);
    expect(st.level).toBe("paused");
  });

  test("override does not touch weekly limits", () => {
    const s = settings((x) => {
      x.budget.weeklyUsd = 20;
      x.budgetOverride = { date: "2026-11-25", extraUsd: 5 };
    });
    expect(evaluateBudget(spend({ totalWeek: 20 }), s, NOW).level).toBe("paused");
  });

  test("disabled switches every limit off, a manager's own included", () => {
    const s = settings((x) => {
      x.budget.enabled = false;
      x.budget.perManager = { m1: { dailyUsd: 1 } };
    });
    const st = evaluateBudget(spend({ totalToday: 999, totalWeek: 999, perManager: { m1: { today: 999, week: 999 } } }), s, NOW);
    expect(st.level).toBe("ok");
    expect(st.perManager.m1).toEqual({ level: "ok", spentTodayUsd: 999 });
  });
});

describe("dayStart and weekWindowStart", () => {
  test("dayStart is local midnight", () => {
    expect(dayStart(NOW)).toBe(new Date(2026, 10, 25).toISOString());
    expect(dayStart(new Date(2026, 10, 25, 0, 0))).toBe(new Date(2026, 10, 25).toISOString());
  });
  test("the week is the 7 local days ending today, whatever the weekday", () => {
    expect(weekWindowStart(NOW)).toBe(new Date(2026, 10, 19).toISOString());
    expect(weekWindowStart(new Date(2026, 10, 25, 0, 0))).toBe(new Date(2026, 10, 19).toISOString());
    expect(weekWindowStart(new Date(2026, 10, 29, 23, 59))).toBe(new Date(2026, 10, 23).toISOString());
  });
  test("week start crosses a month boundary", () => {
    expect(weekWindowStart(new Date(2026, 11, 2))).toBe(new Date(2026, 10, 26).toISOString());
  });
});
