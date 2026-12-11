import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { evaluateBudget } from "../src/budget/budget.eval.ts";
import { runBudget } from "../src/commands/budget.command.ts";
import { runConfig } from "../src/commands/config.command.ts";
import { hostBudgetState } from "../src/commands/dashboard.budget.tick.ts";
import { configEtag } from "../src/config/config.apply.ts";
import { smartSettings } from "../src/config/config.smart.ts";
import { configPath } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { makeSmartModule } from "../src/server/smart.api.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SummaryStrip } from "../src/web/components/managers.summary.tsx";
import { budgetAbility } from "../src/web/lib/abilities.text.ts";
import { draftOf, limitsPatch, todayText, turnOn } from "../src/web/lib/budget.model.ts";
import { useTempHome } from "./test.home.ts";

// The budget is one switch: limits pause only while it is on; saving a limit while a saved off stands never flips it.

useTempHome();
const NOW = new Date(2026, 10, 25, 15, 30); // test-only: local
const save = (budget: unknown) => { mkdirSync(dirname(configPath()), { recursive: true }); writeFileSync(configPath(), JSON.stringify({ smart: { budget } })); };
const saved = () => JSON.parse(readFileSync(configPath(), "utf8")).smart?.budget ?? {};
const settings = () => smartSettings(JSON.parse(readFileSync(configPath(), "utf8")), NOW).settings;
/** The level a manager that spent this much today (and this week) is governed by. */
const level = (today: number) => evaluateBudget({ totalToday: today, totalWeek: today, perManager: { m1: { today, week: today } } }, settings(), NOW).level;
async function put(budget: unknown) {
  const db = openDb();
  const base = "http://127.0.0.1:5757";
  const req = new Request(`${base}/api/smart`, { method: "PUT", headers: { origin: base, "x-cm-token": "t".repeat(64), "content-type": "application/json", "if-match": configEtag(readFileSync(configPath(), "utf8")) }, body: JSON.stringify({ budget }) }); // test-only token
  const res = await makeSmartModule({ call: async () => ({}), now: () => NOW }).write(req, db, "/api/smart", { readOnly: false, token: "t".repeat(64) }, 5757);
  db.close();
  expect(res.status).toBe(200);
}
const config = async (...args: string[]) => {
  const out: string[] = [];
  expect(await runConfig([...args, "--json"], { out: (t) => void out.push(t), env: {} })).toBe(0);
  return JSON.parse(out.at(-1)!);
};
const budget = (...args: string[]) => runBudget(args, { out: () => {}, now: () => NOW } as never);

describe("the page's form", () => {
  test("sends only what was edited, and an untouched prefilled $20 is not sent", () => {
    for (const raw of [{}, { enabled: false }, { dailyUsd: 10, weeklyUsd: 60 }]) {
      save(raw);
      const s = settings().budget;
      const draft = draftOf(s);
      expect(limitsPatch(draft, s)).toEqual({ budget: {} });
      expect(limitsPatch({ ...draft, perManager: { m1: { dailyUsd: "3", weeklyUsd: "" } } }, s)).toEqual({ budget: { perManager: { m1: { dailyUsd: 3 } } } });
      expect(limitsPatch({ ...draft, dailyUsd: "15" }, s)).toEqual({ budget: { dailyUsd: 15 } });
      expect(limitsPatch({ ...draft, weeklyUsd: "70" }, s)).toEqual({ budget: { weeklyUsd: 70 } });
    }
    save({ dailyUsd: 10, weeklyUsd: 60 });
    const s = settings().budget;
    expect(limitsPatch({ ...draftOf(s), weeklyUsd: "" }, s)).toEqual({ budget: { weeklyUsd: null } });
  });

  test("the daily field shows the effective limit; an untouched one is never sent", () => {
    for (const raw of [{}, { enabled: false }, { enabled: true }]) {
      save(raw);
      const st = settings().budget;
      expect(draftOf(st).dailyUsd).toBe("20");
      expect(limitsPatch(draftOf(st), st)).toEqual({ budget: {} });
    }
  });

  test("the toggle saves enabled: true and nothing else", async () => {
    for (const raw of [{ enabled: false }, { dailyUsd: 20 }, { perManager: { m1: { dailyUsd: 3 } } }]) {
      save(raw);
      await put(turnOn());
      expect(saved()).toEqual({ ...raw, enabled: true });
      expect(settings().budget.enabled).toBe(true);
    }
  });

  test("saving limits never flips a saved off", async () => {
    save({ enabled: false });
    await put({ dailyUsd: 15, weeklyUsd: 60 });
    expect(saved()).toEqual({ enabled: false, dailyUsd: 15, weeklyUsd: 60 });
    await put({ enabled: true });
    expect(settings().budget.enabled).toBe(true);
  });
});

describe("limits pause only while the switch is on", () => {
  test("off by default: nothing pauses, whatever is spent; the host sees a guide, not a limit", () => {
    save({});
    expect([level(25), level(500)]).toEqual(["ok", "ok"]);
    const state = evaluateBudget({ totalToday: 25, totalWeek: 25, perManager: {} }, settings(), NOW);
    expect(hostBudgetState(state, settings())).toMatchObject({ limitTodayUsd: 0, guideUsd: 20 });
  });

  test("on: the $20 day pauses at 100% and interrupts at 150%", () => {
    save({ enabled: true });
    expect([level(19), level(20), level(30)]).toEqual(["ok", "paused", "runaway"]);
  });

  test("a saved daily or weekly limit without enabled keeps pausing (older configs)", async () => {
    for (const set of [() => budget("set", "--daily", "10"), () => config("set", "smart.budget.dailyUsd", "10"), () => put({ dailyUsd: 10 })]) {
      save({});
      await set();
      expect(level(10)).toBe("paused");
      await config("reset", "smart.budget.dailyUsd");
      expect(level(500)).toBe("ok");
    }
  });

  test("budget set with a limit turns a saved off back on", async () => {
    save({ enabled: false });
    await budget("set", "--weekly", "100");
    expect(level(100)).not.toBe("ok");
  });
});

test("a dry run of reset enabled says what it would read as", async () => {
  save({ enabled: false, dailyUsd: 10 });
  expect(await config("reset", "smart.budget.enabled", "--dry-run")).toMatchObject({ from: false, to: true, dryRun: true });
  expect((await config("reset", "smart.budget.enabled")).to).toBe(true);
  save({ enabled: true });
  expect(await config("reset", "smart.budget.enabled", "--dry-run")).toMatchObject({ from: true, to: false });
});
