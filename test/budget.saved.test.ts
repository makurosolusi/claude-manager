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

// A limit pauses only when the owner saved it, and only the toggle changes a saved off.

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

  test("a typed 20 is saved; an unsaved one is never shown as saved", async () => {
    for (const raw of [{}, { enabled: false }, { enabled: true }]) {
      save(raw);
      const s = settings().budget;
      expect(draftOf(s).dailyUsd).toBe("");
      const patch = limitsPatch({ ...draftOf(s), dailyUsd: "20" }, s);
      expect(patch).toEqual({ budget: { dailyUsd: 20 } });
      await put((patch as { budget: unknown }).budget);
      expect(saved()).toEqual({ ...raw, dailyUsd: 20 });
      expect(draftOf(settings().budget).dailyUsd).toBe("20");
    }
  });

  test("the tick turns a saved limit back on as saved, and saves true only when there is none", async () => {
    for (const raw of [{ dailyUsd: 20 }, { weeklyUsd: 60 }, { dailyUsd: 10, weeklyUsd: 60 }]) {
      save({ ...raw, enabled: false });
      await put(turnOn(settings().budget));
      expect(saved()).toEqual(raw);
      expect(settings().budget.enabled).toBe(true);
    }
    for (const raw of [{ enabled: false }, { perManager: { m1: { dailyUsd: 3 } } }]) {
      save(raw);
      await put(turnOn(settings().budget));
      expect(saved()).toEqual({ ...raw, enabled: true });
    }
  });

  test("a weekly-only budget shows no daily limit anywhere", () => {
    save({ weeklyUsd: 60 });
    const state = evaluateBudget({ totalToday: 4.2, totalWeek: 4.2, perManager: { m1: { today: 4.2, week: 4.2 } } }, settings(), NOW);
    for (const s of [state, hostBudgetState(state, settings())]) {
      expect(todayText(s)).toBe("Today $4.20");
      const out = renderToStaticMarkup(createElement(SummaryStrip,{ host: "running", budget: { state: s, busy: false, error: null, onOverride: () => {} }, attention: [], canWrite: true } as never));
      expect(out).toContain("$4.20");
      expect(out).not.toContain("of $");
      expect(budgetAbility({manager: { id: "m1" }, budget: { state: s, settings: settings().budget } } as never)).toContain("All managers spent est. $4.20 today.");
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

describe("only a saved limit pauses", () => {
  test("weekly only: no pause at an unsaved $20 a day, from every route", async () => {
    const ways: (() => Promise<unknown>)[] = [() => put({ weeklyUsd: 100 }), () => budget("set", "--weekly", "100"), () => config("set", "smart.budget.weeklyUsd", "100")];
    for (const way of ways) {
      save({});
      await way();
      expect([level(25), level(90), level(100)]).toEqual(["ok", "warn", "paused"]);
      const state = evaluateBudget({ totalToday: 25, totalWeek: 25, perManager: {} }, settings(), NOW);
      expect(hostBudgetState(state, settings())).toMatchObject({ limitTodayUsd: 0, guideUsd: 20 }); // the host sees no daily limit
      expect(draftOf(settings().budget).dailyUsd).toBe("");
    }
  });

  test("a daily limit set then reset stops pausing", async () => {
    for (const set of [() => budget("set", "--daily", "10"), () => config("set", "smart.budget.dailyUsd", "10"), () => put({ dailyUsd: 10 })]) {
      save({});
      await set();
      expect(level(10)).toBe("paused");
      await config("reset", "smart.budget.dailyUsd");
      expect(level(500)).toBe("ok");
    }
  });

  test("enabled saved by the toggle keeps the $20 day; a typed 20 is a saved limit", async () => {
    save({ enabled: true, weeklyUsd: 500 });
    expect(level(20)).toBe("paused");
    save({});
    await budget("set", "--on");
    expect([saved(), level(20)]).toEqual([{ enabled: true }, "paused"]);
    save({});
    await config("set", "smart.budget.dailyUsd", "20");
    expect([saved(), level(20)]).toEqual([{ dailyUsd: 20 }, "paused"]);
  });

  test("budget set with a limit turns a saved off back on: that command says so", async () => {
    save({ enabled: false });
    await budget("set", "--weekly", "100");
    expect([level(25), level(100)]).toEqual(["ok", "paused"]);
  });
});

test("a dry run of reset enabled says what it would read as", async () => {
  save({ enabled: false, dailyUsd: 10 });
  expect(await config("reset", "smart.budget.enabled", "--dry-run")).toMatchObject({ from: false, to: true, dryRun: true });
  expect((await config("reset", "smart.budget.enabled")).to).toBe(true);
  save({ enabled: true });
  expect(await config("reset", "smart.budget.enabled", "--dry-run")).toMatchObject({ from: true, to: false });
});
