import { expect, test } from "bun:test";
import { compareRuns, renderComparison } from "../src/eval/eval.compare.ts";
import { evalCommand } from "../src/commands/eval.command.ts";
import { startRun, writeSummary } from "../src/eval/eval.store.ts";
import { summaryOf } from "./eval.fixture.ts";

test("compare pairs by task and reports the median change", () => {
  const c = compareRuns(summaryOf("a", { tokens: 1000, wallMs: 2000 }), summaryOf("b", { tokens: 800, wallMs: 3000 }));
  expect(c.tasks[0]!.delta.workTokens).toBeCloseTo(-0.2);
  expect(c.tasks[0]!.delta.wallMs).toBeCloseTo(0.5);
  expect(c.overall.workTokens).toBeCloseTo(-0.2);
  expect(renderComparison(c)).toContain("-20%");
});

test("compare refuses a smoke run on either side", () => {
  expect(() => compareRuns(summaryOf("a", { tokens: 1, trials: 1 }), summaryOf("b", { tokens: 1 }))).toThrow(/smoke run/);
  expect(() => compareRuns(summaryOf("a", { tokens: 1 }), summaryOf("b", { tokens: 1, trials: 1 }))).toThrow(/b ran 1 trial/);
});

test("wall time is not compared when a run used concurrency above 1", () => {
  const c = compareRuns(summaryOf("a", { tokens: 100 }), summaryOf("b", { tokens: 90, concurrency: 4 }));
  expect(c.wallComparable).toBe(false);
  expect(c.tasks[0]!.delta.wallMs).toBeNull();
  expect(renderComparison(c)).toContain("wall time is not comparable");
});

test("compare refuses runs with no task in common", () => {
  const b = summaryOf("b", { tokens: 1 });
  b.tasks[0]!.task = "other";
  expect(() => compareRuns(summaryOf("a", { tokens: 1 }), b)).toThrow(/share no task/);
});

test("the table shows the noise floor of a marked A/A pair", () => {
  const noise = compareRuns(summaryOf("base", { tokens: 1000 }), summaryOf("base2", { tokens: 1050, aaOf: "base" }));
  const text = renderComparison(compareRuns(summaryOf("base", { tokens: 1000 }), summaryOf("v2", { tokens: 700 })), noise);
  expect(text).toContain("noise floor (A/A pair base vs base2)");
  expect(text).toContain("+5%");
});

function save(s: ReturnType<typeof summaryOf>) {
  startRun(s.runId);
  writeSummary(s);
}

test("eval compare via the command finds runs by label, shows the noise floor, and refuses smoke", async () => {
  const id = `zz${Date.now()}`;
  for (const s of [summaryOf(`${id}-a`, { tokens: 1000 }), summaryOf(`${id}-a2`, { tokens: 1100, aaOf: `${id}-a` }), summaryOf(`${id}-b`, { tokens: 500 }), summaryOf(`${id}-s`, { tokens: 1, trials: 1 })]) save(s);
  const lines: string[] = [];
  const log = console.log;
  console.log = (m: string) => void lines.push(m);
  try {
    expect(await evalCommand.run(["compare", `${id}-a`, `${id}-b`])).toBe(0);
    await expect(Promise.resolve().then(() => evalCommand.run(["compare", `${id}-a`, `${id}-s`]))).rejects.toThrow(/smoke/);
  } finally {
    console.log = log;
  }
  expect(lines.join("\n")).toContain("-50%");
  expect(lines.join("\n")).toContain(`noise floor (A/A pair ${id}-a vs ${id}-a2)`);
});

test("eval --help and bad usage", async () => {
  const lines: string[] = [];
  const log = console.log;
  console.log = (m: string) => void lines.push(m);
  try {
    expect(await evalCommand.run(["--help"])).toBe(0);
  } finally {
    console.log = log;
  }
  expect(lines[0]).toContain("Usage: claude-manager eval");
  await expect(Promise.resolve().then(() => evalCommand.run(["run", "--trials", "0"]))).rejects.toThrow(/whole number/);
  await expect(Promise.resolve().then(() => evalCommand.run(["compare", "x"]))).rejects.toThrow(/two runs/);
});
