import { expect, test } from "bun:test";
import {
  BUDGET_OVERRIDE_STEP_USD, BUDGET_PAUSE_RATIO, BUDGET_RUNAWAY_RATIO, localDate, nextBudgetOverride, smartDefaults, smartSettings,
} from "../src/config/config.smart.ts";
import { parseConfig } from "../src/config/config.store.ts";

const NOW = new Date(2026, 10, 29, 14, 0); // test-only: local 2026-11-29 14:00
const run = (smart: unknown, now = NOW) => smartSettings({ smart } as never, now);

test("defaults: auto routing, plan guard on, $20/day budget off (notify only)", () => {
  const { settings, warnings } = smartSettings({});
  expect(warnings).toEqual([]);
  expect(settings).toEqual({
    routing: "auto", planGuard: true,
    budget: { enabled: false, dailyUsd: 20, perManager: {} },
    budgetOverride: { date: "", extraUsd: 0 },
    goOn: { afterAdd: true, newDay: false },
  });
  expect("weeklyUsd" in settings.budget).toBe(false);
  expect(smartDefaults().budget.perManager).not.toBe(smartDefaults().budget.perManager); // no shared mutable default
});

test("the constants match the owner's decisions", () => {
  expect([BUDGET_PAUSE_RATIO, BUDGET_RUNAWAY_RATIO]).toEqual([1.0, 1.5]);
  expect(BUDGET_OVERRIDE_STEP_USD).toBe(5);
});

test("valid values pass through", () => {
  const smart = {
    routing: "saver", planGuard: false,
    budget: { enabled: false, dailyUsd: 12.5, weeklyUsd: 60, perManager: { m1: { dailyUsd: 3 }, m2: { weeklyUsd: 10 } } },
    budgetOverride: { date: "2026-11-29", extraUsd: 10 },
    goOn: { afterAdd: false, newDay: true },
  };
  const { settings, warnings } = run(smart);
  expect(warnings).toEqual([]);
  expect(settings).toEqual(smart as never);
});

test("out-of-range numbers clamp with a warning naming the key", () => {
  const r = run({ budget: { dailyUsd: 0, weeklyUsd: 1e9, perManager: { m1: { dailyUsd: -4 } } } });
  expect(r.settings.budget.dailyUsd).toBe(0.5);
  expect(r.settings.budget.weeklyUsd).toBe(10_000);
  expect(r.settings.budget.perManager.m1).toEqual({ dailyUsd: 0.5 });
  expect(r.warnings.map((w) => w.split(":")[0])).toEqual(["smart.budget.dailyUsd", "smart.budget.weeklyUsd", "smart.budget.perManager.m1.dailyUsd"]);
});

test("invalid values fall back to the default with a warning and never throw", () => {
  const r = run({ routing: "turbo", planGuard: "yes", budget: { enabled: 1, dailyUsd: "20", perManager: { m1: 5, m2: { dailyUsd: NaN } } } });
  expect(r.settings).toEqual(smartDefaults());
  expect(r.warnings.length).toBe(6); // one per bad key
  for (const v of [null, 5, "x", [], { budget: [] }, { budget: { perManager: [] } }]) {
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

test("an old smart.triage key loads without a warning, is ignored, and is reported once as a notice", () => {
  const r = run({ routing: "saver", triage: { mode: "auto", dailyCap: 50 } });
  expect(r.warnings).toEqual([]);
  expect(r.notices).toEqual([expect.stringContaining("smart.triage is no longer used")]);
  expect(r.settings).toEqual({ ...smartDefaults(), routing: "saver" });
  expect("triage" in r.settings).toBe(false);
  expect(run({ triage: "garbage" }).warnings).toEqual([]); // any shape is ignored, never validated
  expect(run({ routing: "saver" }).notices).toEqual([]);
});

test("a config round trip keeps smart raw and resolves the same", () => {
  const smart = { routing: "off", budget: { dailyUsd: 7, perManager: { m1: { dailyUsd: 2 } } } };
  const cfg = parseConfig(JSON.stringify({ smart }), "config.json");
  expect(cfg.smart).toEqual(smart as never);
  const again = parseConfig(JSON.stringify(cfg), "config.json");
  expect(smartSettings(again, NOW)).toEqual(smartSettings(cfg, NOW));
  expect(smartSettings(again).settings.budget.dailyUsd).toBe(7);
  expect("smart" in parseConfig("{}", "config.json")).toBe(false);
});
