import { expect, test } from "bun:test";
import {
  BUDGET_OVERRIDE_STEP_USD, BUDGET_PAUSE_RATIO, BUDGET_RUNAWAY_RATIO, BUDGET_WARN_RATIO, TRIAGE_AUTO_MIN_AGREEMENT,
  TRIAGE_AUTO_MIN_DECISIONS, TRIAGE_DAILY_CAP, localDate, nextBudgetOverride, smartDefaults, smartSettings, triageAutoEligible,
} from "../src/config/config.smart.ts";
import { parseConfig } from "../src/config/config.store.ts";

const NOW = new Date(2026, 10, 29, 14, 0); // test-only: local 2026-11-29 14:00
const run = (smart: unknown, now = NOW) => smartSettings({ smart } as never, now);

test("defaults: auto routing, plan guard on, $20/day budget on, triage shadow with the 200 cap", () => {
  const { settings, warnings } = smartSettings({});
  expect(warnings).toEqual([]);
  expect(settings).toEqual({
    routing: "auto", planGuard: true,
    budget: { enabled: true, dailyUsd: 20, perManager: {} },
    budgetOverride: { date: "", extraUsd: 0 },
    triage: { mode: "shadow", dailyCap: 200 },
  });
  expect("weeklyUsd" in settings.budget).toBe(false);
  expect(smartDefaults().budget.perManager).not.toBe(smartDefaults().budget.perManager); // no shared mutable default
});

test("the constants match the owner's decisions", () => {
  expect([BUDGET_WARN_RATIO, BUDGET_PAUSE_RATIO, BUDGET_RUNAWAY_RATIO]).toEqual([0.8, 1.0, 1.5]);
  expect(BUDGET_OVERRIDE_STEP_USD).toBe(5);
  expect([TRIAGE_AUTO_MIN_DECISIONS, TRIAGE_AUTO_MIN_AGREEMENT, TRIAGE_DAILY_CAP]).toEqual([50, 0.95, 200]);
});

test("valid values pass through", () => {
  const smart = {
    routing: "saver", planGuard: false,
    budget: { enabled: false, dailyUsd: 12.5, weeklyUsd: 60, perManager: { m1: { dailyUsd: 3 }, m2: { weeklyUsd: 10 } } },
    budgetOverride: { date: "2026-11-29", extraUsd: 10 },
    triage: { mode: "auto", dailyCap: 50 },
  };
  const { settings, warnings } = run(smart);
  expect(warnings).toEqual([]);
  expect(settings).toEqual(smart as never);
});

test("out-of-range numbers clamp with a warning naming the key", () => {
  const r = run({ budget: { dailyUsd: 0, weeklyUsd: 1e9, perManager: { m1: { dailyUsd: -4 } } }, triage: { dailyCap: 0 } });
  expect(r.settings.budget.dailyUsd).toBe(0.5);
  expect(r.settings.budget.weeklyUsd).toBe(10_000);
  expect(r.settings.budget.perManager.m1).toEqual({ dailyUsd: 0.5 });
  expect(r.settings.triage.dailyCap).toBe(1);
  expect(r.warnings.map((w) => w.split(":")[0])).toEqual(["smart.budget.dailyUsd", "smart.budget.weeklyUsd", "smart.budget.perManager.m1.dailyUsd", "smart.triage.dailyCap"]);
});

test("invalid values fall back to the default with a warning and never throw", () => {
  const r = run({ routing: "turbo", planGuard: "yes", budget: { enabled: 1, dailyUsd: "20", perManager: { m1: 5, m2: { dailyUsd: NaN } } }, triage: { mode: "on", dailyCap: 2.5 } });
  expect(r.settings).toEqual(smartDefaults());
  expect(r.warnings.length).toBe(8); // one per bad key
  for (const v of [null, 5, "x", [], { budget: [] }, { triage: "auto" }, { budget: { perManager: [] } }]) {
    expect(() => run(v)).not.toThrow();
    expect(run(v).settings).toEqual(smartDefaults());
    expect(run(v).warnings.length).toBe(1);
  }
});

test("the override applies only on its local date and resets at midnight", () => {
  const o = { budgetOverride: { date: "2026-11-29", extraUsd: 5 } };
  expect(run(o).settings.budgetOverride).toEqual({ date: "2026-11-29", extraUsd: 5 });
  const r = run(o, new Date(2026, 10, 30, 0, 0)); // local midnight
  expect(r.settings.budgetOverride).toEqual({ date: "", extraUsd: 0 });
  expect(r.warnings).toEqual([]);
  expect(run({ budgetOverride: { date: "29/11", extraUsd: 5 } }).warnings[0]).toContain("smart.budgetOverride");
});

test("nextBudgetOverride stacks today, restarts on a new day, and caps", () => {
  expect(localDate(NOW)).toBe("2026-11-29");
  const one = nextBudgetOverride({ date: "", extraUsd: 0 }, NOW);
  expect(one).toEqual({ date: "2026-11-29", extraUsd: 5 });
  expect(nextBudgetOverride(one, NOW).extraUsd).toBe(10);
  expect(nextBudgetOverride(one, new Date(2026, 10, 30, 9))).toEqual({ date: "2026-11-30", extraUsd: 5 });
  expect(nextBudgetOverride({ date: "2026-11-29", extraUsd: 998 }, NOW).extraUsd).toBe(1_000);
});

test("auto triage is offered only at 50+ decisions and 95%+ agreement", () => {
  expect(triageAutoEligible(50, 0.95)).toBe(true);
  expect(triageAutoEligible(49, 1)).toBe(false);
  expect(triageAutoEligible(500, 0.94)).toBe(false);
});

test("a config round trip keeps smart raw and resolves the same", () => {
  const smart = { routing: "off", budget: { dailyUsd: 7, perManager: { m1: { dailyUsd: 2 } } }, triage: { mode: "off" } };
  const cfg = parseConfig(JSON.stringify({ smart }), "config.json");
  expect(cfg.smart).toEqual(smart as never);
  const again = parseConfig(JSON.stringify(cfg), "config.json");
  expect(smartSettings(again, NOW)).toEqual(smartSettings(cfg, NOW));
  expect(smartSettings(again).settings.budget.dailyUsd).toBe(7);
  expect("smart" in parseConfig("{}", "config.json")).toBe(false);
});
