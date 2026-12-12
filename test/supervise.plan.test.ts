import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beatDir } from "../src/policy/heartbeat.ts";
import { BudgetMonitor } from "../src/supervise/budget.monitor.ts";
import { budgetFinding } from "../src/supervise/budget.monitor.ts";
import { budgetVerdict } from "../src/supervise/budget.rules.ts";
import { clampPlan, declarePlan, parseDeclared } from "../src/supervise/plan.declare.ts";
import { expectedMs } from "../src/supervise/watchdog.expect.ts";
import { watchdogTicker } from "../src/supervise/watchdog.tick.ts";
import { MID, MIN, recorder, T0, view } from "./watchdog.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

const asst = (text: string, extra: object[] = []) => JSON.stringify({ type: "assistant", message: { id: "m1", content: [...extra, { type: "text", text }], usage: { input_tokens: 5, output_tokens: 5 } } }) + "\n";
const transcript = (...lines: string[]) => {
  const p = join(mkdtempSync(join(tmpdir(), "plan-")), "agent.jsonl");
  writeFileSync(p, lines.join(""));
  return p;
};
const GOOD = "PLAN: read; edit; test\nEXPECT: 12 min, 150k tokens\nStarting now.";

describe("parseDeclared", () => {
  test("valid plan: steps, minutes and tokens", () => {
    expect(parseDeclared(GOOD)).toEqual({ steps: ["read", "edit", "test"], expectedMin: 12, tokens: 150_000 });
  });
  test("extra text around the lines is ignored; EXPECT may carry only one number", () => {
    expect(parseDeclared("Sure.\nplan: a; b\nexpect: 20 minutes\nthanks")).toEqual({ steps: ["a", "b"], expectedMin: 20 });
    expect(parseDeclared("EXPECT: 80k tokens")).toEqual({ steps: [], tokens: 80_000 });
  });
  test("missing or malformed EXPECT is null", () => {
    expect(parseDeclared("")).toBeNull();
    expect(parseDeclared("PLAN: a; b; c")).toBeNull();
    expect(parseDeclared("EXPECT: soon, plenty")).toBeNull();
    expect(parseDeclared("EXPECT: 0 min, 0k tokens")).toBeNull();
    expect(parseDeclared(`${"x".repeat(2500)}\nEXPECT: 5 min`)).toBeNull(); // past the bounded head
  });
});

describe("clampPlan", () => {
  const at = "2026-12-12T10:00:00Z";
  test("minutes clamp to 5 min .. the role cap", () => {
    expect(clampPlan({ steps: [], expectedMin: 1 }, "coder", null, at).expectedMs).toBe(5 * MIN);
    expect(clampPlan({ steps: [], expectedMin: 500 }, "coder", null, at).expectedMs).toBe(45 * MIN); // coder cap 45
    expect(clampPlan({ steps: [], expectedMin: 30 }, "coder", null, at).expectedMs).toBe(30 * MIN);
  });
  test("never above the brief's time cap", () => {
    expect(clampPlan({ steps: [], expectedMin: 60 }, "coder", "Time cap: 20 min.", at).expectedMs).toBe(20 * MIN);
  });
  test("tokens clamp to the role budget, and not below the floor", () => {
    expect(clampPlan({ steps: [], tokens: 9_000_000 }, "reviewer", null, at).tokens).toBe(250_000);
    expect(clampPlan({ steps: [], tokens: 1000 }, "reviewer", null, at).tokens).toBe(20_000);
  });
});

describe("declared values drive the judgement", () => {
  test("expectedMs takes the plan over the brief and the role", () => {
    expect(expectedMs("coder", "time cap: 75 min", { expectedMs: 12 * MIN })).toBe(12 * MIN);
    expect(expectedMs("coder", "time cap: 75 min", { tokens: 5 })).toBe(75 * MIN); // a plan without minutes changes nothing
  });
  test("the budget verdict and the monitor use the declared tokens", () => {
    expect(budgetVerdict("coder", 150_000).level).toBe("ok");
    expect(budgetVerdict("coder", 150_000, 100_000)).toMatchObject({ level: "alert", budget: 100_000 });
    expect(budgetVerdict("coder", 200_000, 100_000).level).toBe("alert"); // its own estimate only alerts
    expect(budgetVerdict("coder", 2_000_000, 100_000).level).toBe("drain"); // 2x the role budget drains as before
    const path = transcript(JSON.stringify({ type: "assistant", message: { id: "u1", content: [], usage: { input_tokens: 150_000, output_tokens: 0 } } }) + "\n");
    const mon = new BudgetMonitor();
    expect(mon.step("k1", path, "coder").level).toBe("ok");
    expect(mon.step("k2", path, "coder", 100_000)).toMatchObject({ level: "alert", budget: 100_000 });
  });
});

test("a declared 10M tokens still drains at 2x the role budget, never later", () => {
  const declared = clampPlan({ steps: [], tokens: 10_000_000 }, "reviewer", null, "2026-12-12T10:00:00Z").tokens;
  expect(declared).toBe(250_000);
  expect(budgetVerdict("reviewer", 499_999, declared).level).toBe("alert");
  expect(budgetFinding(budgetVerdict("reviewer", 300_000, 30_000))?.detail).toContain("over its own estimate");
  expect(budgetVerdict("reviewer", 500_000, declared).level).toBe("drain");
});

describe("declarePlan", () => {
  test("parses the first assistant text, clamps it, and writes plan.json once", () => {
    const path = transcript(asst(GOOD));
    const p = declarePlan(MID, "agplanonce", path, "coder", null, T0)!;
    expect(p).toMatchObject({ expectedMs: 12 * MIN, tokens: 150_000, steps: ["read", "edit", "test"], replans: 0 });
    const file = join(beatDir(MID), "agplanonce.plan.json");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(p);
    writeFileSync(path, asst("PLAN: z\nEXPECT: 99 min"), { flag: "w" }); // a later rewrite never changes the promise
    expect(declarePlan(MID, "agplanonce", path, "coder", null, T0 + MIN)).toEqual(p);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(p);
  });
  test("no plan: null, no file; undecided until the worker speaks", () => {
    const p = transcript(asst("", [{ type: "tool_use", id: "t", name: "Read", input: {} }]));
    expect(declarePlan(MID, "agsilent", p, "coder", null)).toBeNull();
    expect(declarePlan(MID, "agsilent", null, "coder", null)).toBeNull();
    writeFileSync(p, asst("I will just start."));
    expect(declarePlan(MID, "agsilent", p, "coder", null)).toBeNull();
    expect(existsSync(join(beatDir(MID), "agsilent.plan.json"))).toBe(false);
  });
});

test("the watchdog tick judges the worker against its declared minutes", async () => {
  const path = transcript(asst("PLAN: a\nEXPECT: 6 min, 60k tokens"));
  const { r, deps } = recorder();
  const tick = watchdogTicker({
    ...deps, managers: () => [{ id: MID, working: false, transcript: null }], workers: () => [view({ agentId: "agtick", transcriptPath: path })],
    brief: () => null, now: () => T0 + 20 * MIN, plan: (id, a, p, role, brief) => declarePlan(id, a, p, role, brief, T0),
  });
  await tick();
  expect(r.alerts.some((a) => a.text.includes("/6m"))).toBe(true);
});
