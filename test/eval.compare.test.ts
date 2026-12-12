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

test("counts show the absolute change, so 0 to 3 full-suite runs is not n/a", () => {
  const c = compareRuns(summaryOf("a", { tokens: 100, fullSuiteRuns: 0 }), summaryOf("b", { tokens: 100, fullSuiteRuns: 3 }));
  expect(c.tasks[0]!.delta.fullSuiteRuns).toBe(3);
  expect(c.overall.fullSuiteRuns).toBe(3);
  expect(renderComparison(c)).toContain("+3");
});

test("compare refuses another model and warns on another CLI version or task set", () => {
  expect(() => compareRuns(summaryOf("a", { tokens: 1 }), summaryOf("b", { tokens: 1, model: "opus" }))).toThrow(/model sonnet.*opus/);
  const b = summaryOf("b", { tokens: 1, cli: "9.9.8" });
  b.tasks.push({ ...b.tasks[0]!, task: "extra" });
  const text = renderComparison(compareRuns(summaryOf("a", { tokens: 1 }), b));
  expect(text).toContain("WARNING: CLI version differs");
  expect(text).toContain("WARNING: task sets differ");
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
  expect(text).toContain("-30%");
  expect(text).not.toMatch(/-30%~/); // -30% is outside the +5% floor
  const inside = renderComparison(compareRuns(summaryOf("base", { tokens: 1000 }), summaryOf("v3", { tokens: 1030 })), noise);
  expect(inside).toMatch(/\+3%~/); // +3% is inside it
  expect(inside).toContain("within the noise floor");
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
