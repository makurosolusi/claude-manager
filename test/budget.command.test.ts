import { describe, expect, test } from "bun:test";
import { CliError } from "../src/cli.error.ts";
import { runBudget, type BudgetDeps } from "../src/commands/budget.command.ts";
import { smartSettings } from "../src/config/config.smart.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { HostDownError } from "../src/host/host.client.ts";
import { saveState } from "../src/host/host.state.ts";
import type { HostCall } from "../src/host/host.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const NOW = new Date(2026, 10, 29, 12, 0, 0); // test-only fixed local noon
let n = 0;

/** Synthetic request rows (test-only): `session` spent `cost` at `ts`. */
function seed(session: string, cost: number, ts = NOW.toISOString()) {
  const db = openDb();
  db.run(
    `INSERT INTO requests (message_id, session_id, agent_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain)
     VALUES (?, ?, NULL, ?, 'claude-opus-5-5', 1, 0, 0, 0, 1, 0, 0, ?, 'v', 0)`,
    [`bm${n++}`, session, ts, cost],
  );
  db.close();
}

function run(args: string[], extra: Partial<BudgetDeps> = {}) {
  const out: string[] = [];
  const calls: HostCall[] = [];
  const deps: BudgetDeps = { now: () => NOW, out: (t) => void out.push(t), call: async (req) => void calls.push(req), ...extra };
  return runBudget(args, deps).then((code) => ({ code, text: out.join("\n"), calls }));
}

const smart = async () => smartSettings(await loadConfig(), NOW).settings;

describe("budget show", () => {
  test("prints today and week against the limits, per manager", async () => {
    seed("m1", 18);
    seed("m1", 2, new Date(2026, 10, 25, 9).toISOString()); // earlier this week
    await run(["set", "--on"]);
    await run(["set", "--manager", "m1", "--daily", "10", "--weekly", "50"]);
    const { code, text } = await run([]);
    expect(code).toBe(0);
    expect(text).toContain("budget on  level runaway"); // m1: 18 of 10
    expect(text).toContain("today  $18.00 / $20.00");
    expect(text).toContain("week   $20.00 / no limit");
    expect(text).toContain("manager m1  today $18.00 / $10.00  week $20.00  runaway");
  });

  test("--json is machine-readable", async () => {
    saveState({ version: 1, managers: [{ id: "m1" }] as never, pins: {} }); // test-only record
    seed("m1", 4);
    seed("owner", 90); // not a manager session: not counted
    await run(["set", "--weekly", "100"]);
    const j = JSON.parse((await run(["--json"])).text);
    expect(j).toMatchObject({ enabled: true, routing: "auto", level: "ok", overrideUsd: 0, today: { spentUsd: 4, limitUsd: null }, week: { spentUsd: 4, limitUsd: 100 } });
  });
});

describe("budget set", () => {
  test("writes the global limits and the on/off switch", async () => {
    await run(["set", "--daily", "35", "--weekly", "120.5"]);
    expect((await smart()).budget).toMatchObject({ enabled: true, dailyUsd: 35, weeklyUsd: 120.5 });
    await run(["set", "--off"]);
    expect((await smart()).budget.enabled).toBe(false);
    await run(["set", "--on"]);
    expect((await smart()).budget).toMatchObject({ enabled: true, dailyUsd: 35 });
  });

  test("a per-manager limit saved while limits are off says so and names the way to turn them on", async () => {
    await run(["set", "--off"]);
    const { text } = await run(["set", "--manager", "a", "--daily", "7"]);
    expect(text).toContain("limits are off");
    expect(text).toContain("budget set --on");
  });

  test("--manager writes per-manager limits and leaves the global ones alone", async () => {
    await run(["set", "--manager", "a", "--manager", "b", "--daily", "7"]);
    const b = (await smart()).budget;
    expect(b.perManager).toEqual({ a: { dailyUsd: 7 }, b: { dailyUsd: 7 } });
    expect([b.enabled, b.dailyUsd]).toEqual([true, 0]); // a saved limit counts as on; the global daily limit stays none
  });

  test.each([
    [["set"], "nothing to change"],
    [["set", "--daily", "abc"], "invalid --daily"],
    [["set", "--daily", "0.01"], "invalid --daily"],
    [["set", "--weekly", "99999"], "invalid --weekly"],
    [["set", "--on", "--off"], "conflict"],
    [["set", "--manager", "a"], "needs --daily or --weekly"],
    [["set", "--manager", "a", "--daily", "5", "--off"], "global budget"],
    [["--daily", "5"], "only \"budget set\""],
    [["bogus"], "Usage"],
  ])("rejects %p", async (args, why) => {
    const err = await run(args).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    expect((err as Error).message).toContain(why);
    expect((await smart()).budget.dailyUsd).toBe(20); // nothing was written
  });
});

describe("budget add", () => {
  test("stacks +$5 and pushes the new state to the host", async () => {
    await run(["set", "--daily", "20"]); // saving a limit turns pausing on, so the host is sent a limit
    await run(["add"]);
    const { text, calls } = await run(["add"]);
    expect((await smart()).budgetOverride.extraUsd).toBe(10);
    expect(text).toContain("+$10.00 today; host updated");
    const sent = calls[0]!;
    expect(sent.verb).toBe("budget.state");
    expect((sent.args as { state: { limitTodayUsd: number } }).state.limitTodayUsd).toBe(30);
  });

  test("budget off: the pushed state has limitTodayUsd 0 and the full perManager", async () => {
    saveState({ version: 1, managers: [{ id: "m1" }] as never, pins: {} }); // test-only record
    await run(["set", "--off"]);
    const state = ((await run(["add"])).calls[0]!.args as { state: { limitTodayUsd: number; perManager: object } }).state;
    expect(state.limitTodayUsd).toBe(0);
    expect(Object.keys(state.perManager)).toEqual(["m1"]);
  });

  test("a down host is not a failure: the override is written and the CLI says so", async () => {
    const call = async () => {
      throw new HostDownError("host not running");
    };
    const { code, text } = await run(["add"], { call });
    expect(code).toBe(0);
    expect(text).toContain("host not updated");
    expect((await smart()).budgetOverride.extraUsd).toBe(5);
  });

  test("any other host error is no failure either: the +$5 is saved, and a retry would add it twice", async () => {
    const call = async () => {
      throw new Error("boom");
    };
    const { code, text } = await run(["add"], { call });
    expect([code, (await smart()).budgetOverride.extraUsd]).toEqual([0, 5]);
    expect(text).toContain("host not updated");
  });
});
